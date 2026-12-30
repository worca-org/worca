// Usage: node approve-command.mjs, with the event, GH_TOKEN, POST_TOKEN and PR_REVIEW_LOGIN in the environment. Exit: 0 noted or refused, 1 something could not be read, written or posted.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { approvedMark, commentApprovers, maintainersOf, MARKER, ownReviews } from './approvals.mjs';
import { commandOf } from './commands.mjs';
import { isFreshComment } from './conflict/texts.mjs';
import { plainLine } from './fix-answer.mjs';
import { gateOf } from './fix-decide.mjs';
import { canApprove, readConfig, toolsOf } from './labels.mjs';
import { workOut } from './labels-again.mjs';
import { DEFAULT_CRITERIA_DIR } from './labels-config.mjs';
import { blockOf } from './review-command.mjs';
import { githubClient } from './threads.mjs';

const CANNOT = 'I can\'t note the approval';
export const REFUSALS = {
  closed: `${CANNOT}: this pull request is closed.`,
  draft: `${CANNOT}: this pull request is a draft.`,
  fork: `${CANNOT}: this pull request comes from a fork, and those are not reviewed here.`,
  who: 'Only a core maintainer other than the author of this pull request can approve it with a comment.',
  review: `${CANNOT}: a review of the newest commit is needed first. Then comment \`worca approve\` again.`,
  moved: `${CANNOT}: I can't tell that this commit was the newest one when you wrote the comment. Please comment \`worca approve\` again.`,
  rule: `${CANNOT}: this repository has no approval rule in \`labels.json\`.`,
  comment: `${CANNOT}: the comment was changed or removed, or you requested changes after it.`,
  many: `${CANNOT}, because this pull request is too long for me to read. Please approve it on GitHub instead.`,
  unread: `${CANNOT} right now: I could not read GitHub. Please try again later.`,
};
const SHOWN = 4;
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const oneLine = (e) => String(e?.message ?? e).replace(/[\r\n]+/g, ' ').slice(0, 200);
const say = (s) => process.stdout.write(`approve-command: ${s}\n`);

export function notedText({ login, head, result }) {
  const noted = `Noted: \`${login}\` approved commit \`${head.slice(0, 7)}\`.`;
  if (!result) return `${noted} The state label follows with the next review or the end of the checks.`;
  const gaps = result.missing.map((m) => plainLine(m.text));
  if (!gaps.length) return `${noted} Nothing else is missing.`;
  return `${noted} Still missing: ${gaps.slice(0, SHOWN).join(' ')}${gaps.length > SHOWN ? ` And ${gaps.length - SHOWN} more.` : ''}`;
}

export async function main(env, { fetch = globalThis.fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const gate = gateOf(event, { isCommand: (body) => commandOf(body) === 'approve', isFreshComment });
  if (!gate.ok) { say(`nothing to do (${gate.why})`); return 0; }
  const { number, login } = gate;
  const own = env.PR_REVIEW_LOGIN;
  const tools = toolsOf({ fetch, env });
  const { repo, api, roleOf } = tools;
  let answered = false;
  const answer = (text) => githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.POST_TOKEN }).addIssueComment({ repo, number, body: `${MARKER}\n${text}` }).then(() => { answered = true; });
  const refuse = async (reason) => { await answer(REFUSALS[reason]); say(`refused (${reason})`); return 0; };
  try {
    const pr = await api.pullRequest({ repo, number });
    const blocked = blockOf(pr, repo, env);
    if (blocked) return await refuse(blocked);
    const head = pr.head.sha;
    const ref = pr.base.ref;
    const author = pr.user?.login;
    const loaded = await readConfig(api, repo, ref, DEFAULT_CRITERIA_DIR);
    if (loaded.kind === 'bad') { say(loaded.error); return 1; }
    const approval = loaded.config?.ready?.approval;
    if (!approval) return await refuse('rule');
    const mayApprove = (who) => canApprove({ approval, roleOf, login: who });
    if (same(login, author) || !(await maintainersOf({ api, repo, ref })).some((m) => same(m, login)) || !(await mayApprove(login))) return await refuse('who');
    const reviews = await api.reviews({ repo, number });
    const last = ownReviews(reviews, own).filter((r) => r.commit_id === head).at(-1);
    if (!last || !(Date.parse(event.comment.created_at) > Date.parse(last.submitted_at))) return await refuse('review');
    const claim = { login, id: event.comment.id };
    const why = {};
    const approvers = await commentApprovers({ api, repo, pr, head, own, reviews, mayApprove, claim, why });
    if (!approvers.some((a) => same(a, login))) return await refuse(why.reason ?? 'comment');
    const work = (dry) => workOut({ tools, env, fetch, now, sleep, say, pr, claim, dry });
    const result = await work(true);
    if ((await api.pullRequest({ repo, number })).head?.sha !== head) return await refuse('review');
    await answer(`${approvedMark({ repo, number, head, login, id: claim.id })}\n${notedText({ login, head, result })}`);
    say('noted');
    return await work(false);
  } catch (e) {
    say(`::error::${oneLine(e)}`);
    if (!answered) await refuse('unread').catch(() => {});
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
