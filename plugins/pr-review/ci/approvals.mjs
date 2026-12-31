import { commandOf } from './commands.mjs';
import { isFreshComment } from './conflict/texts.mjs';
import { DEFAULT_CRITERIA_DIR } from './labels-config.mjs';
import { MAX_NOTIFY_BYTES, notifyPathOf, parseNotifyText } from './notify-config.mjs';

export const MARKER = '<!-- worca:automation -->';
const STAMP = /^<!-- worca:review head=[0-9a-f]{7,40}(?: key=[A-Za-z0-9._:-]{1,80})? -->$/;
const APPROVED = /^<!-- worca:approved pr=(\S{3,200}) head=([0-9a-f]{40}) by=([A-Za-z0-9_-]{1,40}) comment=([1-9][0-9]{0,18}) -->$/;

const MOVES = ['head_ref_force_pushed', 'base_ref_changed', 'automatic_base_change_succeeded'];

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const isBotUser = (u) => u?.type === 'Bot' || String(u?.login ?? '').toLowerCase().endsWith('[bot]');
const at = (v) => Date.parse(v ?? '');

export const approvedMark = ({ repo, number, head, login, id }) => `<!-- worca:approved pr=${repo}#${number} head=${head} by=${login} comment=${id} -->`;

export function ownReviews(reviews, login) {
  return reviews.filter((r) => isBotUser(r.user) && same(r.user.login, login) && STAMP.test(r.body.split('\n', 3)[1]?.trim() ?? ''))
    .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id);
}

export async function maintainersOf({ api, repo, ref }) {
  const file = await api.fileAt({ repo, path: notifyPathOf(DEFAULT_CRITERIA_DIR), ref });
  const parsed = file && file.size <= MAX_NOTIFY_BYTES ? parseNotifyText(file.text) : { ok: false };
  return parsed.ok ? parsed.value.maintainers : [];
}

function markedBy(comment, { own, repo, number, head }) {
  if (!isBotUser(comment.user) || !same(comment.user.login, own) || !isFreshComment(comment)) return null;
  const [marker, mark] = comment.body.split('\n', 2);
  const m = marker === MARKER ? APPROVED.exec(mark ?? '') : null;
  return m && same(m[1], `${repo}#${number}`) && m[2] === head ? { login: m[3], id: Number(m[4]), from: comment.id } : null;
}

export function headThen(pushes, { sha, time }) {
  const last = pushes.findIndex((p) => p.at < time);
  const since = pushes.slice(0, last + 1);
  if (!since.length || since[0].after !== sha || !since.every((p, i) => i === 0 || (p.at <= since[i - 1].at && p.after === since[i - 1].before))) return null;
  // Why: both times are whole seconds, so a push in the second of the comment may be on either side of it.
  return since.some((p) => p.at === time) ? null : since[last].after;
}

export async function commentApprovers({ api, repo, pr, head, own, reviews, mayApprove, claim = null, wasHead = false, why = {} }) {
  const { number } = pr;
  const author = pr.user?.login;
  const reviewed = ownReviews(reviews, own).filter((r) => r.commit_id === head);
  if (!reviewed.length) return [];
  let comments;
  try { comments = await api.issueComments({ repo, number }); } catch (e) {
    if (!e?.over) throw e;
    why.reason = 'many';
    return [];
  }
  const marks = [...comments.map((c) => markedBy(c, { own, repo, number, head })).filter(Boolean), ...(claim ? [claim] : [])];
  if (!marks.length) return [];
  const events = wasHead ? { items: [], over: false } : await api.issueEvents({ repo, number });
  if (events.over) {
    why.reason = 'many';
    return [];
  }
  const maintainers = await maintainersOf({ api, repo, ref: pr.base.ref });
  const named = comments.filter((c) => marks.some((m) => m.id === c.id || m.from === c.id));
  let unedited;
  let pushes;
  try {
    unedited = await api.uneditedComments(named);
    pushes = await api.pushes({ repo: pr.head.repo.full_name, branch: pr.head.ref });
  } catch {
    why.reason = 'unread';
    return [];
  }
  const approvers = [];
  for (const { login, id, from } of marks) {
    if (!unedited.includes(id) || (from && !unedited.includes(from))) continue;
    const c = comments.find((x) => x.id === id);
    if (!c || isBotUser(c.user) || !same(c.user.login, login) || !isFreshComment(c) || commandOf(c.body) !== 'approve') continue;
    if (same(login, author) || !maintainers.some((m) => same(m, login)) || approvers.some((a) => same(a, login))) continue;
    const seen = reviewed.filter((r) => at(r.submitted_at) < at(c.created_at)).at(-1);
    // Why: a comment names no commit, so a force push or a new base branch since the review could put it on another change.
    if (!seen || events.items.some((e) => MOVES.includes(e.event) && !(at(e.created_at) < at(seen.submitted_at)))) {
      why.reason = 'review';
      continue;
    }
    if (headThen(pushes, { sha: pr.head.sha, time: at(c.created_at) }) !== head) {
      why.reason = 'moved';
      continue;
    }
    if (reviews.some((r) => same(r.user.login, login) && ['CHANGES_REQUESTED', 'DISMISSED'].includes(r.state) && !(at(r.submitted_at) <= at(c.created_at)))) continue;
    if (await mayApprove(login)) approvers.push(c.user.login);
  }
  return approvers;
}
