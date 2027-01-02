// Usage: --worca-app DIR --result DIR --repo o/r --number N --head SHA --login L --key K --mode full|recheck --in-row N --total N --state-out DIR [--base-ref REF] [--earlier DIR] [--already true] [--asked LIST], with GH_TOKEN, GITHUB_API_URL, GITHUB_GRAPHQL_URL and GITHUB_STEP_SUMMARY in the environment.
// Exit: 0 done, 1 a GitHub step failed (the job can be run again), 2 a bad argument.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { labelResultOf } from './labels.mjs';
import { githubClient, GithubError } from './threads.mjs';
import { parsePoints, readEarlierFile, isUnread, unreadFrom } from '../gate/earlier.mjs';
import { pointOf } from '../reply/thread.mjs';
import { oneLine } from '../assemble/voice.mjs';
import { threadText } from '../assemble/words.mjs';

export const FIXED_MARK = (id) => `<!-- pr-review:fixed ${id} -->`;
export const WITHDRAWN_MARK = (id) => `<!-- pr-review:withdrawn ${id} -->`;
export const NOW_MARK = (id, head) => `<!-- pr-review:now ${id} ${head.slice(0, 7)} -->`;
export const DISMISS_MESSAGE = 'The points that asked for changes are fixed.';
export const DISMISS_FULL_MESSAGE = 'A new full review asks for no change.';

const MAX_POINTS_BYTES = 1024 * 1024;
const LOGIN = /^(github-actions|[a-z0-9-]{1,100})\[bot\]$/;
const BLOCKING = ['critical', 'major'];
const OPEN = ['new', 'open', 'partly'];

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const sameLogin = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const isOwn = (x, login) => x?.user?.type === 'Bot' && sameLogin(x.user.login, login);
const line = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200);

export function readPointsFile(dir, head) {
  try {
    const file = join(dir, 'points.json');
    if (statSync(file).size > MAX_POINTS_BYTES) return { ok: false, error: 'points.json is larger than 1 MiB' };
    const text = readFileSync(file, 'utf8');
    const parsed = parsePoints(text);
    if (!parsed.ok) return parsed;
    const value = JSON.parse(text);
    if (value.head !== head) return { ok: false, error: 'points.json is for another head' };
    return { ok: true, file: value };
  } catch { return { ok: false, error: 'points.json could not be read' }; }
}

export function readThreadTexts(dir) {
  try {
    const file = join(dir, 'threads.json');
    const { threads } = statSync(file).size > MAX_POINTS_BYTES ? {} : JSON.parse(readFileSync(file, 'utf8'));
    return new Map(Object.entries(threads));
  } catch { return new Map(); }
}

export function stateOf({ number, head, base, mode, inRow, total, points, unread, held, reasons = [], earlier = [], login, label, asked }) {
  const known = new Set((points?.points ?? []).map((p) => p.id));
  const carried = earlier.filter((p) => held || !known.has(p.id)).map(({ answers, said, ...p }) => ({ ...p, why: '' }));
  const own = held ? [] : points?.points ?? [];
  const list = points || carried.length ? { version: 1, from: points?.from ?? null, head, points: [...carried, ...own].slice(0, 100) } : null;
  return {
    version: 2, number, head, base: base || null, mode, inRow, total, points: list,
    unread: unread ?? unreadFrom([]), nextFull: held || !points || !unread || reasons.includes('challenge'), ...(login ? { login } : {}), ...(label && !label.bad ? { label } : {}), ...(asked ? { asked: asked === 'none' ? [] : asked.split(',') } : {}),
  };
}

export function hasBlocking(points) {
  return (points?.points ?? []).some((p) => BLOCKING.includes(p.severity) && OPEN.includes(p.status));
}

export function verdictOf(dir) {
  try {
    const v = JSON.parse(readFileSync(join(dir, 'verdict.json'), 'utf8'))?.verdict;
    return typeof v === 'string' && /^[a-z_]{1,32}$/.test(v) ? v : null;
  } catch { return null; }
}

export function checkedOf(dir) {
  try {
    const file = join(dir, 'checked.json');
    const value = statSync(file).size > MAX_POINTS_BYTES ? null : JSON.parse(readFileSync(file, 'utf8'));
    return { reasons: Array.isArray(value?.reasons) ? value.reasons : [], unread: isUnread(value?.unread) ? value.unread : null };
  } catch { return { reasons: [], unread: null }; }
}

export function planActions({ threads, reviews, points, mode, head, login, key, readStamp, marker, verdict, reasons = [], earlier = [], already = false, texts = new Map() }) {
  const worded = (p) => { const t = threadText(texts.get(p.id), p.status); return t && oneLine(t, 600); };
  const plan = { replies: [], collapses: [], dismissals: [] };
  const ownRoots = threads.filter((t) => isOwn(t.comments?.[0], login));
  if (points && (mode === 'recheck' || points.from !== null)) {
    for (const p of points.points.filter((x) => x.status === 'fixed' || x.status === 'withdrawn')) {
      const fixed = p.status === 'fixed';
      const mark = fixed ? FIXED_MARK(p.id) : WITHDRAWN_MARK(p.id);
      for (const t of ownRoots.filter((x) => pointOf(x.comments[0].body) === p.id)) {
        const root = t.comments[0];
        if (!t.comments.slice(1).some((c) => isOwn(c, login) && c.body.includes(mark))) {
          const why = oneLine(p.why, 600);
          const text = worded(p) || (fixed ? `**Fixed in \`${head.slice(0, 7)}\`.** Thanks!` : `**You're right, I take this back.**${why ? ` ${why}` : ''}`);
          plan.replies.push({ rootId: root.id, body: `${marker}\n${mark}\n${text}` });
        }
        if (!root.isMinimized) plan.collapses.push({ nodeId: root.nodeId, classifier: fixed ? 'RESOLVED' : 'OUTDATED', rootId: root.id });
      }
    }
    const before = new Map(earlier.map((p) => [p.id, p.consequence]));
    for (const p of points.points.filter((x) => ['open', 'partly'].includes(x.status) && before.has(x.id) && before.get(x.id) !== x.consequence)) {
      const mark = NOW_MARK(p.id, head);
      for (const t of ownRoots.filter((x) => pointOf(x.comments[0].body) === p.id && !x.comments.slice(1).some((c) => isOwn(c, login) && c.body.includes(mark)))) {
        const done = p.status === 'partly' && p.why ? ` Fixed already: ${oneLine(p.why, 600)}` : '';
        plan.replies.push({ rootId: t.comments[0].id, body: `${marker}\n${mark}\n${worded(p) || `**${p.status === 'partly' ? 'Partly fixed' : 'Still open'} in \`${head.slice(0, 7)}\`.** ${oneLine(p.consequence, 600)}${done}`}` });
      }
    }
  }
  if (mode === 'full' && !already) {
    const judgedApart = new Set(earlier.map((p) => p.id));
    const current = new Set(reviews.filter((r) => isOwn(r, login)).filter((r) => {
      const s = readStamp(r.body);
      return s && head.startsWith(s.head) && s.key === key;
    }).map((r) => r.id));
    if (current.size) {
      for (const t of ownRoots) {
        const root = t.comments[0];
        if (pointOf(root.body) && !judgedApart.has(pointOf(root.body)) && !current.has(root.review_id) && !root.isMinimized) plan.collapses.push({ nodeId: root.nodeId, classifier: 'OUTDATED', rootId: root.id });
      }
    }
  }
  const posted = already ? reviews.find((r) => {
    if (!isOwn(r, login)) return false;
    const s = readStamp(r.body);
    return s && s.key === key && head.startsWith(s.head);
  }) : null;
  const unjudged = earlier.some((p) => BLOCKING.includes(p.severity) && !points?.points.some((x) => x.id === p.id));
  const judged = (root) => points?.points.some((p) => p.id === pointOf(root.body));
  const answered = (t) => t.comments.slice(1).some((c) => isOwn(c, login) && [FIXED_MARK, WITHDRAWN_MARK].some((mark) => c.body.includes(mark(pointOf(t.comments[0].body)))));
  const requests = reviews.filter((r) => isOwn(r, login) && r.state === 'CHANGES_REQUESTED').map((r) => r.id);
  const allKnown = earlier.some((p) => BLOCKING.includes(p.severity))
    && ownRoots.every((t) => !pointOf(t.comments[0].body) || !requests.includes(t.comments[0].review_id) || judged(t.comments[0]) || answered(t));
  if (points && !unjudged && !['held', 'result', 'challenge', ...(allKnown ? [] : ['diff'])].some((r) => reasons.includes(r)) && (!already || (posted && posted.state !== 'CHANGES_REQUESTED')) && (verdict === 'request_changes' ? false : verdict ? true : !hasBlocking(points))) {
    plan.dismissals = requests;
  }
  return plan;
}

export async function main(argv, { fetch = globalThis.fetch, env = process.env } = {}) {
  const say = (s) => process.stdout.write(`${s}\n`);
  const app = arg(argv, '--worca-app');
  const result = arg(argv, '--result');
  const repo = arg(argv, '--repo');
  const number = Number(arg(argv, '--number'));
  const head = arg(argv, '--head');
  const login = arg(argv, '--login');
  const key = arg(argv, '--key');
  const mode = arg(argv, '--mode');
  const inRow = Number(arg(argv, '--in-row'));
  const total = Number(arg(argv, '--total'));
  const stateOut = arg(argv, '--state-out');
  const already = arg(argv, '--already') === 'true';
  const baseRef = arg(argv, '--base-ref');
  const event = arg(argv, '--event');
  const earlierDir = arg(argv, '--earlier');
  const asked = arg(argv, '--asked');
  if (!app || !result || !stateOut || !key || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo)) || !Number.isSafeInteger(number) || number < 1
    || !/^[0-9a-f]{40}$/.test(String(head)) || !LOGIN.test(String(login)) || !['full', 'recheck'].includes(mode)
    || !Number.isInteger(inRow) || inRow < 0 || !Number.isInteger(total) || total < 0) {
    say('::error::PR review: usage: --worca-app DIR --result DIR --repo R --number N --head SHA --login L --key K --mode full|recheck --in-row N --total N --state-out DIR');
    return 2;
  }
  const base = resolve(app);
  const { AUTOMATION_MARKER } = await import(pathToFileURL(join(base, 'src/core/automations.mjs')).href);
  const { readStamp } = await import(pathToFileURL(join(base, 'src/core/automation-reviews.mjs')).href);

  const before = earlierDir ? readEarlierFile(earlierDir) : { ok: true, earlier: { points: [] } };
  if (!before.ok) {
    say(`::error::PR review: the earlier points could not be read (${line(before.error)}), so the stored result stays as it was`);
    return 1;
  }
  const earlier = before.earlier.points;
  const pointsRead = readPointsFile(result, head);
  const points = pointsRead.ok ? pointsRead.file : null;
  const { reasons, unread } = checkedOf(result);
  const held = reasons.includes('held');
  mkdirSync(stateOut, { recursive: true });
  writeFileSync(join(stateOut, 'state.json'), JSON.stringify(stateOf({ number, head, base: baseRef, mode, inRow, total, points, unread, held, reasons, earlier, login, label: event ? labelResultOf(result, event) : null, asked: already ? undefined : asked })));
  if (held) say('PR review: the review was held, so the next push gets a full review');
  else if (!points) say('PR review: the result holds no points file, so earlier threads keep their state');

  const client = githubClient({ fetch, apiUrl: env.GITHUB_API_URL || 'https://api.github.com', graphqlUrl: env.GITHUB_GRAPHQL_URL, token: env.GH_TOKEN });
  let failed = false;
  const attempt = async (what, fn) => {
    try { await fn(); return true; } catch (e) {
      failed = true;
      say(`::error::PR review: ${what} failed (${line(e?.message ?? e)})`);
      return false;
    }
  };
  let live = null;
  if (!(await attempt('reading the pull request', async () => { live = await client.pullRequest({ repo, number }); }))) return 1;
  if (live?.head?.sha !== head) {
    say('PR review: the pull request moved on, so no thread or review is touched');
    return 0;
  }
  let threads = null;
  let reviews = null;
  if (!(await attempt('reading the review threads', async () => { threads = await client.reviewThreads({ repo, number, withReviewIds: true }); }))) return 1;
  if (!(await attempt('reading the reviews', async () => { reviews = await client.reviews({ repo, number }); }))) return 1;

  const plan = planActions({ threads, reviews, points, mode, head, login, key, readStamp, marker: AUTOMATION_MARKER, verdict: verdictOf(result), reasons, earlier, already, texts: readThreadTexts(result) });
  const notReplied = new Set();
  for (const r of plan.replies) {
    if (!(await attempt(`posting the reply in thread ${r.rootId}`, () => client.reply({ repo, number, rootId: r.rootId, body: r.body })))) notReplied.add(r.rootId);
  }
  for (const c of plan.collapses) {
    if (notReplied.has(c.rootId)) continue;
    await attempt(`collapsing thread ${c.rootId}`, () => client.collapse({ nodeId: c.nodeId, classifier: c.classifier }));
  }
  for (const id of plan.dismissals) {
    try { await client.dismissReview({ repo, number, id, message: mode === 'full' ? DISMISS_FULL_MESSAGE : DISMISS_MESSAGE }); } catch (e) {
      if (e instanceof GithubError && e.status >= 400 && e.status < 500) {
        const text = `PR review: the earlier review ${id} was not dismissed (HTTP ${e.status}). Changes stay requested until a maintainer dismisses it.`;
        say(`::warning::${text}`);
        if (env.GITHUB_STEP_SUMMARY) { try { appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`); } catch {} }
      } else {
        failed = true;
        say(`::error::PR review: dismissing review ${id} failed (${line(e?.message ?? e)})`);
      }
    }
  }
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
