// Usage: node forks.mjs --reason REASON --number N --head SHA, with GH_TOKEN, GITHUB_REPOSITORY, PR_REVIEW_LOGIN and PR_REVIEW_LABEL in the environment. Exit: 0 said, 1 not posted, 2 a bad argument.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { headThen, MARKER } from './approvals.mjs';
import { commandOf } from './commands.mjs';
import { isFreshComment, WRITE_ROLES } from './conflict/texts.mjs';
import { main as postCheck } from './post-check.mjs';
import { githubClient } from './threads.mjs';

export const forksOn = (env) => ['', 'true'].includes(String(env.PR_REVIEW_FORKS ?? '').toLowerCase());
export const isFork = (pr, repo) => pr?.head?.repo?.full_name !== repo;
export const FORK_NEXT = "Push the fix whenever you're ready. New commits start no review here: a person with write access asks for it again.";

const MAX_ASKERS = 20;
const MAX_ASK_MS = 60 * 60000;
const BASE_CHANGED = ['base_ref_changed', 'automatic_base_change_succeeded'];
const TITLE = 'Not reviewed: the review did not start';
const TEXTS = {
  bot: ({ label }) => `No review started: on a pull request from a fork, a person with write access sets the label \`${label}\` or comments \`worca review\`.`,
  who: ({ label }) => `I can't start a review: on a pull request from a fork, only a person with write access can ask for one, with the label \`${label}\` or the comment \`worca review\`.`,
  moved: () => 'I did not start the review, because the newest commit or the base branch is not the one it was asked for: please look at the change and ask again.',
  unread: () => "I did not start the review, because I can't tell who asked for it or for which commit: please ask again.",
  newer: () => 'The review is finished but not posted, because new commits arrived or the base branch changed while it ran: please look at the change and ask again.',
};

const lower = (v) => String(v ?? '').toLowerCase();
const isBot = (login) => lower(login).endsWith('[bot]');
const at = (v) => Date.parse(v ?? '');

async function askerOf({ client, repo, number, label, sender, canWrite }) {
  const { items, over } = await client.issueEvents({ repo, number });
  const baseMoved = (time) => items.some((e) => BASE_CHANGED.includes(e.event) && !(at(e.created_at) < time));
  const [before, set] = [null, null, ...items.filter((e) => e.event === 'labeled' && lower(e.label) === lower(label))].slice(-2);
  if (over || !set?.actor || lower(set.actor) !== lower(sender?.login)) return { stop: 'unread' };
  if (sender.type !== 'Bot' && !isBot(set.actor)) return (await canWrite(set.actor)) ? { time: at(set.created_at), baseMoved } : { stop: 'who' };
  const asks = (await client.issueComments({ repo, number }))
    .filter((c) => commandOf(c.body) === 'review' && c.user.type !== 'Bot' && isFreshComment(c) && !(at(c.created_at) < at(before?.created_at)) && at(c.created_at) <= at(set.created_at) && at(set.created_at) - at(c.created_at) <= MAX_ASK_MS).reverse();
  const people = [...new Set(asks.map((c) => c.user.login))].slice(0, MAX_ASKERS);
  for (const login of people) {
    if (!(await canWrite(login))) continue;
    const ask = asks.find((c) => c.user.login === login);
    return (await client.uneditedComments([ask])).includes(ask.id) ? { time: at(ask.created_at), baseMoved } : { stop: 'unread' };
  }
  return { stop: 'bot' };
}

export async function forkStop({ client, repo, pr, label, event, permissionOf }) {
  try {
    const canWrite = async (login) => WRITE_ROLES.includes(await permissionOf(login));
    const ask = await askerOf({ client, repo, number: pr.number, label, sender: event.sender, canWrite });
    if (ask.stop) return ask.stop;
    const { sha } = pr.head;
    if (event.pull_request?.head?.sha !== sha || event.pull_request.base?.ref !== pr.base?.ref || ask.baseMoved(ask.time)) return 'moved';
    const pushes = await client.pushes({ repo: pr.head.repo.full_name, branch: pr.head.ref });
    if (pushes[0]?.after !== sha) return 'unread';
    return headThen(pushes, { sha, time: ask.time }) === sha ? '' : 'moved';
  } catch { return 'unread'; }
}

export async function main(argv, { env = process.env, fetch = globalThis.fetch, check = postCheck } = {}) {
  let values;
  try { ({ values } = parseArgs({ args: argv, options: { reason: { type: 'string' }, number: { type: 'string' }, head: { type: 'string' } }, strict: true })); } catch { values = {}; }
  const { reason, head } = values;
  if (!Object.hasOwn(TEXTS, reason ?? '') || !/^[1-9][0-9]{0,9}$/.test(values.number ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) {
    process.stderr.write('forks: --reason bot|who|moved|unread|newer, --number and a 40-hex --head are required\n');
    return 2;
  }
  const repo = env.GITHUB_REPOSITORY;
  const text = TEXTS[reason]({ label: env.PR_REVIEW_LABEL || 'worca-review' });
  const code = await check(['--neutral', 'true', '--repo', repo, '--head', head, '--login', env.PR_REVIEW_LOGIN ?? '', '--title', reason === 'newer' ? 'Superseded: the pull request has moved on' : TITLE, '--summary', text]);
  // Why: a bot can set the label again and again from text a stranger writes, so only a person gets a comment.
  if (reason === 'bot') return code;
  try {
    await githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.GH_TOKEN }).addIssueComment({ repo, number: Number(values.number), body: `${MARKER}\n${text}` });
  } catch (e) {
    process.stdout.write(`::error::PR review: the comment could not be posted (${String(e?.message ?? e).slice(0, 200)})\n`);
    return 1;
  }
  return code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
