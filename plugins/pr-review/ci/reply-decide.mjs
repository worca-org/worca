// Usage: node reply-decide.mjs, with the settings in the environment (see main). Exit: 0 nothing to do or threads written, 1 unreadable.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { githubClient, ownLogin as ownLoginOf } from './threads.mjs';
import { budgetCheck, parseHeld } from './budget.mjs';
import { pointOf } from '../reply/thread.mjs';

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_THREADS = 3;
const MAX_COMMENTS = 100;
const LOGIN = /^(github-actions|[a-z0-9-]{1,100})\[bot\]$/;
const SHA = /^[0-9a-f]{40}$/;
const WRITE = ['admin', 'write'];
const PER_COMMENT = 3000;
const MAX_BLOCKS = 30;
const MAX_TOTAL = 20000;
const HEADER_BOUND = 240;
const BODY_LIMIT = 65536;
const TITLE_LIMIT = 1024;
const ANSWER_MARKER = /<!-- pr-review:answer (\d+) -->/g;
const KEPT_MARKER = /<!-- pr-review:(?:issue [0-9a-f]{12}|answer \d+) -->/g;

const sameLogin = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const timeOf = (c) => Date.parse(c?.created_at ?? '') || 0;
const isPerson = (c) => c?.user?.type === 'User' && !String(c.user.login ?? '').endsWith('[bot]');
const isOwn = (c, own) => c?.user?.type === 'Bot' && sameLogin(c.user.login, own);

const isWriter = (c, writers) => isPerson(c) && writers.has(String(c.user.login).toLowerCase());

export function dueComment(thread, { ownLogin, writers = new Set() }) {
  const after = thread.comments.slice(1);
  let named = 0;
  for (const c of after) {
    if (!isOwn(c, ownLogin)) continue;
    for (const m of c.body.matchAll(ANSWER_MARKER)) named = Math.max(named, Number(m[1]));
  }
  const newest = after.findLast((c) => isWriter(c, writers));
  return newest && newest.id > named ? newest : null;
}

export function selectThreads(threads, { ownLogin, writers = new Set(), nowMs, maxThreads = MAX_THREADS, perDay = 10 }) {
  const dayStart = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate());
  let today = 0;
  let newestAt = 0;
  const due = [];
  for (const t of threads) {
    const root = t.comments[0];
    if (!root) continue;
    const ours = t.comments.slice(1).filter((c) => isOwn(c, ownLogin));
    today += ours.filter((c) => timeOf(c) >= dayStart && c.body.search(ANSWER_MARKER) >= 0).length;
    if (!isOwn(root, ownLogin) || !pointOf(root.body) || t.isResolved) continue;
    const comment = dueComment(t, { ownLogin, writers });
    if (!comment) continue;
    newestAt = Math.max(newestAt, timeOf(comment));
    due.push({ thread: t, answeredId: comment.id, at: timeOf(comment) });
  }
  due.sort((a, b) => a.at - b.at);
  const room = Math.max(0, perDay - today);
  const take = Math.min(maxThreads, room);
  return { picked: due.slice(0, take).map(({ thread, answeredId }) => ({ thread, answeredId })), waiting: Math.max(0, due.length - take), today, newestAt };
}

function cutBody(body) {
  const text = body.trim();
  if (text.length <= PER_COMMENT) return body;
  const markers = text.match(KEPT_MARKER) ?? [];
  const issue = markers.find((m) => m.startsWith('<!-- pr-review:issue'));
  const answer = markers.findLast((m) => m.startsWith('<!-- pr-review:answer'));
  const tail = [issue, answer].filter(Boolean).join('\n');
  return `${text.replace(KEPT_MARKER, '').slice(0, PER_COMMENT - tail.length - 1).trimEnd()}\n${tail}`;
}

const sizeOf = (c) => HEADER_BOUND + c.body.length + 2 * c.body.split('\n').length;

export function fileComments(thread, answeredId, { ownLogin, writers = new Set() }) {
  const [root, ...rest] = thread.comments;
  const end = rest.findIndex((c) => c.id === answeredId);
  const kept = [root, ...rest.slice(0, end + 1).filter((c) => isOwn(c, ownLogin) || isWriter(c, writers))].map((c) => ({ ...c, body: cutBody(c.body) }));
  let total = kept.reduce((sum, c) => sum + sizeOf(c), 0);
  while (kept.length > 2 && (kept.length > MAX_BLOCKS || total > MAX_TOTAL)) total -= sizeOf(kept.splice(1, 1)[0]);
  return kept;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join(',') === [...keys].sort().join(',');
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
const str = (v) => typeof v === 'string';

function checkComment(c) {
  if (!sameKeys(c, ['id', 'nodeId', 'body', 'user', 'author_association', 'created_at', 'isMinimized'])
    || !posInt(c.id) || !str(c.nodeId) || !str(c.body) || !sameKeys(c.user, ['login', 'type']) || !str(c.user.login)
    || !['Bot', 'User'].includes(c.user.type) || !str(c.author_association) || !str(c.created_at) || typeof c.isMinimized !== 'boolean') {
    throw new Error('threads file: a comment has the wrong shape');
  }
}

export function parseThreadsFile(text) {
  const raw = String(text ?? '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) throw new Error('threads file: larger than 1 MiB');
  let obj;
  try { obj = JSON.parse(raw); } catch { throw new Error('threads file: not valid JSON'); }
  if (!sameKeys(obj, ['version', 'repo', 'ownLogin', 'pr', 'threads']) || obj.version !== 1) throw new Error('threads file: wrong keys or version');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(obj.repo)) || !LOGIN.test(String(obj.ownLogin))) throw new Error('threads file: bad repo or own login');
  const pr = obj.pr;
  if (!sameKeys(pr, ['number', 'title', 'body', 'html_url', 'user', 'head', 'base']) || !posInt(pr.number) || !str(pr.title) || !str(pr.body) || !str(pr.html_url)
    || !sameKeys(pr.user, ['login']) || !str(pr.user.login) || !sameKeys(pr.head, ['sha']) || !SHA.test(String(pr.head.sha))
    || !sameKeys(pr.base, ['ref', 'repo']) || !str(pr.base.ref) || !sameKeys(pr.base.repo, ['full_name']) || !str(pr.base.repo.full_name)) {
    throw new Error('threads file: the pull request has the wrong shape');
  }
  if (!Array.isArray(obj.threads) || obj.threads.length < 1 || obj.threads.length > MAX_THREADS) throw new Error('threads file: 1 to 3 threads are expected');
  for (const t of obj.threads) {
    if (!sameKeys(t, ['id', 'nodeId', 'path', 'line', 'answeredId', 'comments']) || !posInt(t.id) || !str(t.nodeId)
      || !(t.path === null || str(t.path)) || !(t.line === null || Number.isSafeInteger(t.line)) || !posInt(t.answeredId)) {
      throw new Error('threads file: a thread has the wrong shape');
    }
    if (!Array.isArray(t.comments) || t.comments.length < 1 || t.comments.length > MAX_COMMENTS) throw new Error('threads file: a thread has no comments or more than 100');
    t.comments.forEach(checkComment);
    if (t.comments.at(-1).id !== t.answeredId) throw new Error('threads file: answeredId is not the last comment');
  }
  return obj;
}

const lineOf = (s) => String(s).replace(/[\r\n]+/g, ' ').slice(0, 200);

function candidatesOf(event, repo) {
  const run = event?.workflow_run ?? {};
  return (Array.isArray(run.pull_requests) ? run.pull_requests : [])
    .filter((p) => Number.isSafeInteger(p?.number) && (p.base?.repo?.full_name === repo || String(p.base?.repo?.url ?? '').endsWith(`/repos/${repo}`)))
    .map((p) => p.number);
}

export async function openPulls({ client, event, repo, forks = false }) {
  const run = event.workflow_run ?? {};
  const from = forks ? run.head_repository?.full_name : repo;
  if (!from) return [];
  let numbers = candidatesOf(event, repo);
  if (!numbers.length) {
    const owner = run.head_repository?.owner?.login ?? String(run.head_repository?.full_name ?? '').split('/')[0];
    const found = await client.openPullsForHead({ repo, owner, branch: String(run.head_branch ?? '') });
    numbers = found.filter((p) => p?.head?.repo?.full_name === from && Number.isSafeInteger(p.number)).map((p) => p.number);
  }
  numbers = [...new Set(numbers)].sort((a, b) => a - b);
  const pulls = [];
  for (const number of numbers) {
    const pr = await client.pullRequest({ repo, number });
    if (pr?.state === 'open' && pr.head?.repo?.full_name === from) pulls.push(pr);
  }
  return pulls;
}

export async function main(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const out = (pairs) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, Object.entries(pairs).map(([k, v]) => `${k}=${v}\n`).join(''));
  };
  const nothing = (message) => {
    if (message) process.stdout.write(`${message}\n`);
    out({ count: 0, held: '' });
    return 0;
  };
  if (env.PR_REVIEW_SELECTED === '0') return nothing();
  const repo = env.GITHUB_REPOSITORY;
  let event;
  try { event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); } catch { return nothing('PR review: the event could not be read.'); }
  if (event?.workflow_run?.head_repository?.full_name !== repo) return nothing('PR review: replies are not answered on pull requests from forks.');

  const client = githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', graphqlUrl: env.GITHUB_GRAPHQL_URL, token: env.GH_TOKEN });
  let own;
  try { own = env.PR_REVIEW_LOGIN || ownLoginOf({}); } catch { own = 'github-actions[bot]'; }
  let pr;
  let selected;
  let chosenWriters;
  try {
    const pulls = await openPulls({ client, event, repo });
    if (!pulls.length) return nothing('PR review: no open pull request of this repository was found for the comment.');
    const permissions = new Map();
    const results = [];
    for (const candidate of pulls) {
      const threads = await client.reviewThreads({ repo, number: candidate.number });
      const writers = new Set();
      for (const t of threads) {
        if (t.isResolved || !isOwn(t.comments[0], own) || !pointOf(t.comments[0].body)) continue;
        for (const c of t.comments.slice(1)) {
          if (!isPerson(c)) continue;
          const login = c.user.login.toLowerCase();
          if (!permissions.has(login)) {
            const level = await client.permission({ repo, login });
            permissions.set(login, WRITE.includes(level));
            if (!permissions.get(login)) process.stdout.write(`PR review: ${lineOf(login)} has no write access, the reply is not answered\n`);
          }
          if (permissions.get(login)) writers.add(login);
        }
      }
      results.push({ pr: candidate, writers, selected: selectThreads(threads, { ownLogin: own, writers, nowMs: now() }) });
    }
    const best = results.reduce((a, b) => (b.selected.newestAt > a.selected.newestAt ? b : a));
    if (pulls.length > 1) process.stdout.write(`PR review: ${pulls.length} open pull requests share this branch, answering #${best.pr.number}\n`);
    pr = best.pr;
    selected = best.selected;
    chosenWriters = best.writers;
  } catch (e) {
    process.stdout.write(`::error::PR review: the review threads could not be read (${lineOf(e?.message ?? e)})\n`);
    return 1;
  }

  if (env.PR_REVIEW_MONTHLY_BUDGET_USD && env.PR_REVIEW_BUDGET_ALLOWED !== 'true') {
    if (!selected.picked.length && !env.PR_REVIEW_BUDGET_HELD) return nothing(`PR review: no reply is due (${selected.today} answered today).`);
    let held = null;
    let problem = 'the budget decision is missing';
    try { held = parseHeld(env.PR_REVIEW_BUDGET_HELD); } catch (e) { problem = e.message; }
    if (held?.kind === 'reached') {
      if (!selected.picked.length) return nothing();
      out({ count: 0, held: JSON.stringify(held) });
      process.stdout.write('PR review: monthly budget reached, the reply is held back\n');
      return 0;
    }
    const message = held?.kind === 'unreadable' ? `the monthly budget could not be checked: ${lineOf(held.message)}`
      : held?.kind === 'limit' || held?.kind === 'workflow' ? budgetCheck(held).summary
      : held?.kind === 'setting' ? `${held.name} is not a valid amount` : problem;
    process.stdout.write(`::error::PR review: ${message}\n`);
    return 1;
  }

  if (!selected.picked.length) return nothing(`PR review: no reply is due (${selected.today} answered today).`);
  const file = {
    version: 1, repo, ownLogin: own,
    pr: {
      number: pr.number, title: String(pr.title ?? '').slice(0, TITLE_LIMIT), body: String(pr.body ?? '').slice(0, BODY_LIMIT), html_url: String(pr.html_url ?? ''), user: { login: String(pr.user?.login ?? '') },
      head: { sha: pr.head.sha }, base: { ref: pr.base.ref, repo: { full_name: pr.base.repo.full_name } },
    },
    threads: selected.picked.map(({ thread, answeredId }) => ({
      id: thread.id, nodeId: thread.nodeId, path: thread.path, line: thread.line, answeredId,
      comments: fileComments(thread, answeredId, { ownLogin: own, writers: chosenWriters }),
    })),
  };
  const text = JSON.stringify(file);
  try { parseThreadsFile(text); writeFileSync(env.OUT, text); } catch (e) {
    process.stdout.write(`::error::PR review: the threads could not be written (${lineOf(e.message)})\n`);
    return 1;
  }
  out({ count: file.threads.length, number: pr.number, 'head-sha': pr.head.sha, held: '' });
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.env).then((c) => process.exit(c));
}
