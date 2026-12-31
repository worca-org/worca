// Usage: --worca-app DIR --repo R --number N --login L [--answers FILE] [--threads FILE] [--held JSON-FILE], with GH_TOKEN, GITHUB_API_URL and GITHUB_GRAPHQL_URL in the environment.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { githubClient } from './threads.mjs';
import { parseAnswersFile } from './reply-answer.mjs';
import { parseHeld } from './budget.mjs';
import { parseThreadsFile } from './reply-decide.mjs';
import { pointOf } from '../reply/thread.mjs';
import { cleanText } from '../reply/template.mjs';
import { WITHDRAWN_MARK } from './recheck-post.mjs';

const CLASSIFIER = { fixed: 'RESOLVED', withdrawn: 'OUTDATED' };
export const NO_ANSWER = 'This could not be answered this time. A new reply in this thread asks again.';
const LOGIN = /^(github-actions|[a-z0-9-]{1,100})\[bot\]$/;

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const sameLogin = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const isOwn = (c, login) => c?.user?.type === 'Bot' && sameLogin(c.user.login, login);
const line = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200);

export async function main(argv, { fetch = globalThis.fetch, now = Date.now, env = process.env } = {}) {
  const say = (s) => process.stdout.write(`${s}\n`);
  const app = arg(argv, '--worca-app');
  const repo = arg(argv, '--repo');
  const number = Number(arg(argv, '--number'));
  const login = arg(argv, '--login');
  if (!app || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo)) || !Number.isSafeInteger(number) || number < 1 || !LOGIN.test(String(login))) {
    say('::error::PR review: usage: --worca-app DIR --repo R --number N --login L [--answers FILE] [--threads FILE] [--held FILE]');
    return 2;
  }
  let answers = null;
  const answersFile = arg(argv, '--answers');
  if (answersFile) {
    try { answers = parseAnswersFile(readFileSync(answersFile, 'utf8')).answers; } catch (e) {
      say(`::error::PR review: the answers did not validate (${line(e.message)})`);
      return 2;
    }
  }
  let threadsFile = null;
  const threadsPath = arg(argv, '--threads');
  if (threadsPath) {
    try {
      threadsFile = parseThreadsFile(readFileSync(threadsPath, 'utf8'));
      if (threadsFile.repo !== repo || threadsFile.pr.number !== number) throw new Error('the file is for another pull request');
    } catch (e) {
      say(`::error::PR review: the threads did not validate (${line(e.message)})`);
      return 2;
    }
  }
  let held = null;
  const heldFile = arg(argv, '--held');
  if (heldFile) {
    try { held = parseHeld(readFileSync(heldFile, 'utf8')); } catch (e) {
      say(`::error::PR review: the budget decision did not validate (${line(e.message)})`);
      return 2;
    }
  }
  const { AUTOMATION_MARKER } = await import(pathToFileURL(join(resolve(app), 'src/core/automations.mjs')).href);
  const client = githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', graphqlUrl: env.GITHUB_GRAPHQL_URL, token: env.GH_TOKEN });
  let failed = false;
  const attempt = async (what, fn) => {
    try { await fn(); return true; } catch (e) {
      failed = true;
      say(`::error::PR review: ${what} failed (${line(e?.message ?? e)})`);
      return false;
    }
  };

  const chosen = threadsFile ? threadsFile.threads.map((t) => ({ threadId: t.id, answeredId: t.answeredId })) : (answers ?? []).map((a) => ({ threadId: a.threadId, answeredId: a.answeredId }));
  if (chosen.length) {
    let threads = null;
    if (!(await attempt('reading the review threads', async () => { threads = await client.reviewThreads({ repo, number }); }))) return 1;
    let headMatches = null;
    const headIsRead = async () => {
      if (headMatches === null) {
        headMatches = false;
        const headRead = await attempt('reading the pull request head', async () => { headMatches = (await client.pullRequest({ repo, number })).head?.sha === threadsFile.pr.head.sha; });
        if (headRead && !headMatches) say('PR review: the pull request head changed since the threads were read, nothing is collapsed');
      }
      return headMatches;
    };
    for (const { threadId, answeredId } of chosen) {
      const a = answers?.find((x) => x.threadId === threadId && x.answeredId === answeredId) ?? null;
      const thread = threads.find((t) => t.id === threadId);
      const root = thread?.comments[0];
      if (!thread || !isOwn(root, login) || !pointOf(root.body) || thread.isResolved) { say(`PR review: thread ${threadId} is no longer ours or open`); continue; }
      const answerMarker = `<!-- pr-review:answer ${answeredId} -->`;
      if (!thread.comments.slice(1).some((c) => isOwn(c, login) && c.body.includes(answerMarker))) {
        const body = `${AUTOMATION_MARKER}\n${answerMarker}\n${a?.disposition === 'withdrawn' ? `${WITHDRAWN_MARK(pointOf(root.body))}\n` : ''}${a ? cleanText(a.reply).trim() : NO_ANSWER}`;
        if (!(await attempt(`posting the reply in thread ${threadId}`, () => client.reply({ repo, number, rootId: root.id, body })))) continue;
      }
      const classifier = a && CLASSIFIER[a.disposition];
      if (classifier && !root.isMinimized && threadsFile && await headIsRead()) await attempt(`collapsing thread ${threadId}`, () => client.collapse({ nodeId: root.nodeId, classifier }));
    }
  }

  if (held && held.kind === 'reached') {
    const month = new Date(now()).toISOString().slice(0, 7);
    const marker = `<!-- pr-review:reply-budget ${month} -->`;
    await attempt('posting the budget notice', async () => {
      const existing = await client.issueComments({ repo, number });
      if (existing.some((c) => sameLogin(c.user.login, login) && c.body.includes(marker))) return;
      const body = `${AUTOMATION_MARKER}\n${marker}\nReplies in review threads are paused: this month's reviews reached the monthly budget (PR_REVIEW_MONTHLY_BUDGET_USD). `
        + `They start again on ${held.resetsAt.slice(0, 10)} 00:00 UTC.`;
      await client.addIssueComment({ repo, number, body });
    });
  }
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
