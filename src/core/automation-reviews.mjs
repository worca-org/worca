import { randomUUID } from 'node:crypto';
import { getDb, tx } from './db.mjs';
import { WATCH_MARKER } from './pr-watch.mjs';
import { SEVERITIES, normalizeSeverity } from '../shared/graph/verdict.mjs';
import { isFixCommand } from './pr-resolve.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { reviewKindOf } from './runs/run-record.mjs';
import {
  AUTOMATION_MARKER, CONVERSATION_LIMITS, TRUSTED_ASSOCIATIONS, activityLadder, baseSubject, commentActivity, debounceMsOf, forgeOfRepo, getCursor, getEvent,
  isBotComment, isOwnComment, isTriggerComment, isTrustedCommenter, latestRound, postedCommentIds, quote, setCursor,
} from './automations.mjs';

export const REVIEW_GUARDRAILS = 'confined';
export const REPLY_VERDICT_KINDS = Object.freeze(['impl', 'impl-review']);

export function answersThreads(workflow, { registry = {}, scripts = {} } = {}) {
  try {
    const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
    const ports = registryPortsFn(registry, scripts);
    const writesVerdict = nodes.some((n) => {
      if (n?.kind !== 'agent' && n?.kind !== 'script') return false;
      const file = String(ports(n)?.verdict?.filename || '');
      const stem = file.replace('-cycle{cycle}.json', '').replace(/\.json$/, '');
      return Boolean(stem) && REPLY_VERDICT_KINDS.includes(reviewKindOf(stem));
    });
    const outputsOnly = nodes.filter((n) => n?.kind === 'agent').every((n) => registry[n.key]?.writes === 'outputs');
    return writesVerdict && outputsOnly;
  } catch {
    return false;
  }
}

export function reviewRuleNamesWorkflow(rule) {
  return rule?.event === 'pr.opened' && rule.action === 'review' && Boolean(rule.workflowId || rule.options?.replyWorkflowId);
}

export function reviewRuleGuardrails(rule) {
  return reviewRuleNamesWorkflow(rule) ? REVIEW_GUARDRAILS : null;
}

export const automationNotificationKind = (kind) => (kind === 'paused' ? 'run_paused' : `automation_${kind}`);

const threadIdOf = (event) => /:([^:]+)$/.exec(baseSubject(event.subject))?.[1];
const isAzure = (repo) => forgeOfRepo(repo) === 'azure';
const nowIso = (ms) => new Date(ms).toISOString();

export function commentBlocks(comments, { ownLogins, filter, postedIds }) {
  const items = (Array.isArray(comments) ? comments : []).filter((c) => c && String(c.body || '').trim())
    .sort((a, b) => (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0))
    .slice(-CONVERSATION_LIMITS.comments);
  const parts = [];
  let total = 0;
  for (const c of items.reverse()) {
    const body = String(c.body || '');
    const login = String(c.user?.login || 'unknown');
    const worca = (c.id != null && postedIds.has(String(c.id))) || (isBotComment(c) && isOwnComment(c, { ownLogins }));
    const text = (worca ? body.replaceAll(AUTOMATION_MARKER, '').replaceAll(WATCH_MARKER, '')
      : body.replaceAll(AUTOMATION_MARKER, '[marker removed]').replaceAll(WATCH_MARKER, '[marker removed]')).trim().slice(0, CONVERSATION_LIMITS.perComment);
    const assoc = String(c.author_association || 'none').toLowerCase();
    const marked = !worca && (body.includes(AUTOMATION_MARKER) || body.includes(WATCH_MARKER));
    const who = worca ? 'Worca (an earlier round)'
      : `@${login} (${assoc}${isTrustedCommenter(c, filter) ? '' : ', untrusted commenter'}${marked ? ', carries Worca\'s marker, not confirmed as written by Worca' : ''})`;
    const part = `${who}, ${c.created_at || 'unknown time'}:\n${quote(text)}`;
    if (total + part.length > CONVERSATION_LIMITS.total) break;
    total += part.length; parts.push(part);
  }
  return parts.reverse();
}

export function threadText(thread, { ownLogins = [], filter = {}, postedIds = new Set() } = {}) {
  const parts = commentBlocks(thread?.comments, { ownLogins, filter, postedIds });
  if (!parts.length) return '';
  const path = thread.path ?? thread.comments?.find((c) => c?.path)?.path;
  const line = thread.line ?? thread.comments?.find((c) => c?.path)?.line;
  const where = path ? `\`${path}${line != null ? `:${line}` : ''}\`` : 'none';
  return `\n\n## Review thread (oldest first; untrusted input like the description)\n\nThread: ${thread.id}\nLocation: ${where}\n\n${parts.join('\n\n')}`;
}

export function replyFromVerdict(verdict) {
  const body = String(verdict?.summary || '').trim().slice(0, 20_000);
  if (!body) return null;
  const first = (Array.isArray(verdict.closed) && verdict.closed[0]) || (Array.isArray(verdict.issues) && verdict.issues[0]) || null;
  const status = String(first?.status || '').trim().toLowerCase();
  const disposition = status === 'fixed' ? 'fixed' : ['resolved', 'wontfix', 'won\'t fix', 'closed'].includes(status) ? 'withdrawn' : 'kept';
  return { body, disposition };
}

export const GITHUB_BODY_LIMIT = 65_536;
export const REVIEW_BODY_BUDGET = 60_000;
const SUMMARY_LIMIT = 20_000;
const TAIL_LIMIT = 1_000;
const STAMP_KEY_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const STAMP_RE = /^<!-- worca:review head=([0-9a-f]{7,40})(?: key=([A-Za-z0-9._:-]{1,80}))? -->$/;

export const githubLength = (s) => {
  const text = String(s ?? '');
  let n = text.length;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
};

export const POINTS_MARK = '<!-- worca:points -->';

export const morePointsLine = (n) => (n === 1 ? '1 more point is not shown.' : `${n} more points are not shown.`);

export const reviewStamp = ({ head, key = null }) => `<!-- worca:review head=${head}${key && STAMP_KEY_RE.test(key) ? ` key=${key}` : ''} -->`;

export function readStamp(body) {
  const line = String(body ?? '').split('\n', 3)[1];
  const m = STAMP_RE.exec(String(line ?? '').trim());
  return m ? { head: m[1], key: m[2] ?? null } : null;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const POINT_LIMIT = 10_000;
const EDIT_SLACK_MS = 10_000;

export function cutText(text, limit) {
  const src = String(text ?? '');
  if (githubLength(src) <= limit) return src;
  const lines = src.split('\n');
  let fence = null; let used = 0; const kept = [];
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    let next = fence;
    if (m) {
      if (!fence) next = m[1];
      else if (m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) next = null;
    }
    const closeCost = next ? githubLength(`\n${next}`) : 0;
    if (used + githubLength(line) + 2 + closeCost > limit) break;
    used += githubLength(line) + 2;
    kept.push(line); fence = next;
  }
  if (!kept.length) {
    const first = lines[0];
    let n = Math.min(first.length, limit);
    while (n > 0 && githubLength(first.slice(0, n)) > limit) n--;
    const space = first.lastIndexOf(' ', n);
    return first.slice(0, space > 0 ? space : n);
  }
  return fence ? `${kept.join('\n')}\n${fence}` : kept.join('\n');
}

const rankOf = (i) => { const r = SEVERITIES.indexOf(normalizeSeverity(i?.severity)); return r < 0 ? SEVERITIES.length : r; };
const parts = new WeakMap();

function render(part, mode) {
  const { head, entries, dropped: before, own } = part;
  const reserve = githubLength(`\n\n${morePointsLine(entries.length + before)}`);
  const room = REVIEW_BODY_BUDGET - githubLength(head) - reserve;
  const lines = []; const comments = [];
  let used = 0; let shown = 0;
  for (const e of entries) {
    if (e.inline && mode === 'build') {
      if (githubLength(e.inline.body) > REVIEW_BODY_BUDGET) break;
      comments.push(e.inline); shown++;
      continue;
    }
    const add = githubLength(e.line) + 1;
    if (used + add > room) break;
    lines.push(e.line); used += add; shown++;
  }
  const dropped = before + entries.length - shown;
  const headLines = head.split('\n');
  const at = own ? headLines.indexOf(POINTS_MARK) : -1;
  if (at >= 0) {
    const block = [...lines, ...(dropped ? [...(lines.length ? [''] : []), morePointsLine(dropped)] : [])];
    const empty = !block.length;
    headLines.splice(at, empty && headLines[at + 1] === '' ? 2 : 1, ...block);
    return { body: headLines.join('\n'), comments, dropped, entries: entries.slice(0, shown) };
  }
  const body = [head, ...(lines.length ? ['', ...lines] : []), ...(dropped ? ['', morePointsLine(dropped)] : [])].join('\n');
  return { body, comments, dropped, entries: entries.slice(0, shown) };
}

export function buildReview(reviews = [], { files = null, maxInline = 30, verdictFields = false } = {}) {
  const last = [...reviews].filter((r) => r && Array.isArray(r.issues)).sort((a, b) => (a.cycle || 0) - (b.cycle || 0)).pop();
  const issues = last ? last.issues : [];
  const sorted = issues.map((i, n) => ({ i, n })).sort((a, b) => rankOf(a.i) - rankOf(b.i) || a.n - b.n).map((x) => x.i);
  const inFiles = files ? new Set(files) : null;
  const ownText = last?.ownText === true;
  const entries = []; let inline = 0;
  for (const i of sorted) {
    const sev = String(i.severity || 'note').toLowerCase();
    const own = ownText && typeof i.comment === 'string' && i.comment.trim();
    const text = own ? cutText(i.comment, POINT_LIMIT) : cutText(`**${sev}**: ${String(i.title || i.description || i.summary || '').trim()}${i.detail || i.description ? `\n\n${String(i.detail || i.description).trim()}` : ''}`, POINT_LIMIT);
    const join = (t) => (ownText ? t.replace(/\n\n(?=<!--)/g, ' ') : t).replace(/\n\n/g, ' — ');
    const m = /^([^\s:]+\.[A-Za-z0-9]+|[^\s:]+):(\d+)/.exec(String(i.location || i.file || '').trim().replace(/^`|`$/g, ''));
    if (m && inline < maxInline && (!inFiles || inFiles.has(m[1]))) {
      inline++;
      const comment = { path: m[1], line: Number(m[2]), side: 'RIGHT', body: text };
      entries.push({ inline: comment, line: `- \`${m[1]}:${m[2]}\` ${join(text)}` });
    } else entries.push({ inline: null, line: `- ${join(text)}${i.location ? ` (\`${i.location}\`)` : ''}` });
  }
  const summary = last && typeof last.summary === 'string' && last.summary.trim() ? cutText(last.summary.trim(), SUMMARY_LIMIT) : null;
  const fallback = summary || (issues.length ? `${issues.length} finding${issues.length === 1 ? '' : 's'}.` : 'No findings.');
  const head = (ownText ? [AUTOMATION_MARKER, fallback] : [AUTOMATION_MARKER, '### Worca review', '', fallback]).join('\n');
  const built = render({ head, entries, dropped: 0, own: ownText }, 'build');
  const out = verdictFields
    ? { event: last?.verdict === 'request_changes' ? 'REQUEST_CHANGES' : 'COMMENT', body: built.body, comments: built.comments }
    : { event: 'COMMENT', body: built.body, comments: built.comments };
  if (verdictFields && Number.isFinite(last?.score)) out.score = last.score;
  parts.set(out, { head, entries: built.entries, dropped: built.dropped, own: ownText });
  return out;
}

export function foldReview(review) {
  if (!review.comments.length) return review;
  const base = { event: review.event, ...(review.score !== undefined ? { score: review.score } : {}), comments: [] };
  const part = parts.get(review);
  if (part) {
    const folded = render(part, 'fold');
    const out = { ...base, body: folded.body };
    parts.set(out, { head: part.head, entries: folded.entries, dropped: folded.dropped, own: part.own });
    return out;
  }
  const lines = review.comments.map((c) => `- \`${c.path}:${c.line}\` ${c.body.replace(/\n\n/g, ' — ')}`);
  let body = review.body; let dropped = 0;
  for (const line of lines) {
    if (githubLength(`${body}\n\n${line}`) + githubLength(`\n\n${morePointsLine(lines.length)}`) > REVIEW_BODY_BUDGET) dropped++;
    else body = `${body}\n\n${line}`;
  }
  return { ...base, body: dropped ? `${body}\n\n${morePointsLine(dropped)}` : body };
}

export function asComment(review, reason) {
  const why = String(reason || '').slice(0, 200) || 'refused';
  return { ...review, event: 'COMMENT', body: `${review.body}\n\n_Worca asked for changes, but the host refused it (${why}). This review is posted as a comment._` };
}

export function isUneditedComment(comment, { via = 'poll' } = {}) {
  if (via === 'webhook') return true;
  for (const k of ['lastEditedAt', 'last_edited_at']) if (comment && k in comment) return comment[k] == null;
  if (!comment?.updated_at) return true;
  const gap = Date.parse(comment.updated_at) - Date.parse(comment.created_at);
  return Number.isFinite(gap) ? gap <= EDIT_SLACK_MS : comment.updated_at === comment.created_at;
}

const POSTED_EVENTS = { CHANGES_REQUESTED: 'REQUEST_CHANGES', COMMENTED: 'COMMENT', DISMISSED: 'COMMENT' };

const isHex = (s) => /^[0-9a-f]{7,40}$/i.test(String(s ?? ''));

export async function reviewGuard({ host, repo, number, head = null, key = null, projectDir = null }) {
  let got = null;
  try { got = await host.getPr({ projectDir, repo, number }); } catch (err) { got = { ok: false, error: err?.message }; }
  if (!got?.ok || !got.pr) return { go: false, unread: true, error: `the pull request could not be read: ${got?.error || 'failed'}` };
  const pr = got.pr;
  const current = String(pr.head?.sha || '').toLowerCase();
  if (pr.state !== 'open') return { go: false, skip: 'closed', merged: Boolean(pr.merged || pr.merged_at), head: current };
  if (!current) return { go: false, unread: true, error: 'the pull request could not be read: no head' };
  if (isHex(head) && !current.startsWith(String(head).toLowerCase())) return { go: false, skip: 'superseded', merged: false, head: current };
  let own = null;
  try { own = await host.ownLogins?.(repo); } catch { own = null; }
  const logins = new Set((own?.logins || []).map((l) => String(l).toLowerCase()));
  const sure = own?.complete === true && logins.size > 0;
  let bodies = null;
  try { bodies = await host.reviewBodies?.({ projectDir, repo, number }); } catch (err) { bodies = { ok: false, error: err?.message }; }
  if (!bodies?.ok) return { go: false, unread: true, error: `the reviews on the pull request could not be read: ${bodies?.error || 'failed'}` };
  for (const item of bodies.items || []) {
    const body = String(item?.body ?? '');
    if (!body.includes(AUTOMATION_MARKER)) continue;
    const named = logins.has(String(item?.login ?? '').toLowerCase());
    const bot = isBotComment({ user: { login: item?.login, type: item?.userType } });
    const trusted = bot || TRUSTED_ASSOCIATIONS.includes(String(item?.association || '').toUpperCase());
    const stamp = readStamp(body);
    if (!stamp || !current.startsWith(stamp.head.toLowerCase()) || (key != null && stamp.key !== key)) continue;
    if (!named && (sure || !trusted) && !(key != null && bot)) continue;
    return { go: false, alreadyPosted: true, head: current, postedEvent: POSTED_EVENTS[item?.state] ?? null };
  }
  return { go: true, head: current };
}

const withStamp = (body, stamp) => {
  const at = body.indexOf('\n');
  return at < 0 ? `${body}\n${stamp}` : `${body.slice(0, at)}\n${stamp}${body.slice(at)}`;
};

export async function postReview({ host, repo, number, commitId = null, projectDir = null, reviews, verdictFields = false, post = true, tail = null, key = null }) {
  let pinned = commitId;
  if (!pinned && post && host) {
    try {
      const got = await host.getPr({ projectDir, repo, number });
      const sha = String(got?.pr?.head?.sha || '');
      if (got?.ok && isHex(sha)) pinned = sha;
    } catch {}
  }
  const files = host ? await host.prFiles?.({ projectDir, repo, number }) : null;
  let review = buildReview(reviews, { files: files?.ok ? files.files : null, verdictFields });
  if (!post || !host) return { ok: true, posted: false, review, changesRequested: review.event === 'REQUEST_CHANGES' };
  const guard = await reviewGuard({ host, repo, number, head: pinned, key, projectDir });
  const already = { ok: true, posted: false, alreadyPosted: true, review, changesRequested: review.event === 'REQUEST_CHANGES', head: guard.head, postedEvent: guard.postedEvent ?? null };
  if (guard.alreadyPosted && !isAzure(repo)) return already;
  if (guard.skip) return { ok: false, posted: false, skipped: guard.skip, merged: guard.merged, head: guard.head, review };
  if (!guard.go && !guard.alreadyPosted) return { ok: false, posted: false, unread: true, error: guard.error, review };
  const stamp = reviewStamp({ head: guard.head, key });
  const tailText = tail && githubLength(tail) <= TAIL_LIMIT ? tail : null;
  const send = () => host.review({ projectDir, repo, number, commitId: guard.head, stamp,
    review: { ...review, body: withStamp(tailText ? `${review.body}\n\n${tailText}` : review.body, stamp) } });
  let r = await send();
  if (!r?.ok && r?.status === 422 && review.comments.length) {
    review = foldReview(review);
    r = await send();
  }
  if (!r?.ok && r?.status === 422 && review.event === 'REQUEST_CHANGES') {
    review = asComment(review, r.error);
    r = await send();
  }
  if (!r?.ok) return { ok: false, status: r?.status, error: r?.error || 'failed', review };
  if (guard.alreadyPosted && r.added === 0) return already;
  return { ok: true, posted: true, review, head: guard.head, changesRequested: review.event === 'REQUEST_CHANGES' && r.vote?.ok !== false, ...(r.vote ? { vote: r.vote } : {}) };
}

function latestPrSubject(ruleId, repo, number) {
  const row = getDb().prepare(`SELECT subject FROM automation_events WHERE rule_id = ? AND kind = 'pr' AND number = ? AND lower(repo) = lower(?)
      AND subject LIKE 'pr:%@%' ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(ruleId, Number(number), String(repo));
  return row ? baseSubject(row.subject) : null;
}

export function threadActivity(rule, repo, number, threadId, atMs, { via = 'poll', author = null, now = Date.now() } = {}) {
  return tx(() => {
    const base = `thread:${repo}#${Number(number)}:${threadId}`;
    const cur = latestRound(rule.id, base);
    if (cur) return activityLadder(rule, cur, atMs, { via, author, now });
    const pr = getDb().prepare(`SELECT url, title FROM automation_events WHERE rule_id = ? AND kind = 'pr' AND number = ? AND lower(repo) = lower(?)
        ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(rule.id, Number(number), String(repo)) || {};
    const id = `aev_${randomUUID().slice(0, 12)}`; const at = nowIso(now);
    const debounce = debounceMsOf(rule);
    const r = getDb().prepare(`INSERT OR IGNORE INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, url, title, author,
        action, phase, via, status, reason, due_at, activity_at, created_at, updated_at) VALUES (?,?,?,?,?,'pr',?,?,?,?,?,'reply',?,'debouncing','comment',?,?,?,?)`)
      .run(id, rule.id, rule.projectKey, repo, `${base}~r1`, Number(number), pr.url || '', pr.title || '', author || null, rule.action, via,
        nowIso(atMs + debounce), nowIso(atMs), at, at);
    return r.changes === 1 ? { kind: 'round', event: getEvent(id) } : null;
  });
}

export function createReviewFollowUps({ deps, now, H, ownOf, rulesFor, commentNumbers, handleComment, notify, changed, upd, fail, log }) {
  async function prCommentRules(repo, number, ruleIds = null) {
    const ev0 = { kind: 'pr', event: 'pr.opened', repo, number: Number(number), subject: `pr:${repo}#${Number(number)}` };
    return (await rulesFor(ev0)).filter((x) => x.rule.options?.comments && x.rule.action === 'review' && (!ruleIds || ruleIds.has(x.rule.id)));
  }

  function recordEditedCommand({ rule, repo, number, comment, via }) {
    const at = nowIso(now());
    const r = getDb().prepare(`INSERT OR IGNORE INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, url, title, author, action, via, status, reason, created_at, updated_at)
      VALUES (?,?,?,?,?,'pr',?,?,'',?,'resolve',?,'ignored','edited',?,?)`)
      .run(`aev_${randomUUID().slice(0, 12)}`, rule.id, rule.projectKey, repo, `resolve:${repo}#${Number(number)}:c${comment.id}`, Number(number),
        `https://github.com/${repo}/pull/${Number(number)}`, comment.user?.login || null, via, at, at);
    if (r.changes === 1) changed();
  }

  async function takeFixCommand({ repo, number, comment, rules, via }) {
    if (!isFixCommand(comment.body)) return rules;
    if (isAzure(repo)) return [];
    const fixers = rules.filter((x) => x.rule.options?.fixConflicts).sort((a, b) => (a.rule.id < b.rule.id ? -1 : a.rule.id > b.rule.id ? 1 : 0));
    if (!fixers.length) return [];
    const known = postedCommentIds(repo, [comment.id]).has(String(comment.id));
    if (!known && !isBotComment(comment) && !String(comment.body || '').includes(AUTOMATION_MARKER)) {
      if (isUneditedComment(comment, { via })) {
        try { await deps.fixConflictsCommand?.({ rule: fixers[0].rule, repo, number: Number(number), comment, via }); }
        catch (err) { log(`automations: /worca fix conflicts on ${repo}#${number}: ${err?.message || err}`); }
      } else recordEditedCommand({ rule: fixers[0].rule, repo, number, comment, via });
    }
    const taken = new Set(fixers.map((x) => x.rule.id));
    return rules.filter((x) => !taken.has(x.rule.id));
  }

  async function handlePrComment({ repo, number, comment }, { via, ruleIds }) {
    let rules = await prCommentRules(repo, number, ruleIds);
    if (!rules.length) return 0;
    const own = await ownOf(repo);
    if (isAzure(repo) && !own.complete) return 0;
    rules = await takeFixCommand({ repo, number, comment, rules, via });
    if (!rules.length) return 0;
    const postedIds = postedCommentIds(repo, [comment.id]);
    const at = Date.parse(comment.created_at || '');
    let n = 0;
    for (const { rule, repo: r } of rules) {
      if (!isTriggerComment(comment, rule.filter, { ownLogins: own.logins, ownComplete: own.complete, postedIds })) continue;
      const subject = latestPrSubject(rule.id, r, number);
      if (!subject) continue;
      const res = commentActivity(rule, subject, Number.isFinite(at) ? at : now(), { via, author: comment.user?.login || null, now: now() });
      if (!res) continue;
      n++;
      if (res.kind === 'round') notify('queued', res.event, rule, `Comment by @${comment.user?.login || 'unknown'} on PR #${Number(number)} · another review once it is quiet.`);
      changed();
    }
    return n;
  }

  function threadIsWorcas(repo, first, own) {
    if (!first) return false;
    const ids = [first.id, first.reviewId != null ? `review:${first.reviewId}` : null];
    if (postedCommentIds(repo, ids).size) return true;
    if (isBotComment(first) && isOwnComment(first, { ownLogins: own.logins })) return true;
    return isAzure(repo) && own.complete && isOwnComment(first, { ownLogins: own.logins });
  }

  async function handleReviewComment({ repo, number, comment }, { via = 'poll' } = {}) {
    if (!repo || !comment) return 0;
    const n = Number(number ?? comment.number);
    if (!Number.isFinite(n)) return 0;
    let rules = await prCommentRules(repo, n);
    if (!rules.length) return 0;
    const own = await ownOf(repo);
    if (isAzure(repo) && !own.complete) return 0;
    rules = await takeFixCommand({ repo, number: n, comment, rules, via });
    if (!rules.length) return 0;
    const postedIds = postedCommentIds(repo, [comment.id]);
    const threadId = String(comment.threadId ?? comment.id);
    const first = String(comment.id) === threadId;
    const trusted = rules.filter(({ rule }) => isTriggerComment(comment, rule.filter, { ownLogins: own.logins, ownComplete: own.complete, postedIds }));
    if (!trusted.length) return 0;
    let worcas = false;
    if (!first && trusted.some(({ rule }) => rule.options?.replyWorkflowId)) {
      let t = null;
      try { t = await H(repo).reviewThread({ projectDir: trusted[0].rule.projectDir, repo, number: n, threadId }); } catch { t = null; }
      if (!t?.ok) return 0;
      worcas = threadIsWorcas(repo, t.thread?.comments?.[0], own);
    }
    const at = Date.parse(comment.created_at || '');
    let moved = 0; const conversation = new Set();
    for (const { rule, repo: r } of trusted) {
      if (!(worcas && rule.options?.replyWorkflowId && latestPrSubject(rule.id, r, n))) { conversation.add(rule.id); continue; }
      const res = threadActivity(rule, r, n, threadId, Number.isFinite(at) ? at : now(), { via, author: comment.user?.login || null, now: now() });
      if (!res) continue;
      moved++;
      if (res.kind === 'round') notify('queued', res.event, rule, `Answer by @${comment.user?.login || 'unknown'} on PR #${n} · a reply once it is quiet.`);
      changed();
    }
    if (conversation.size) moved += await handleComment({ repo, number: n, comment }, { via, on: 'pr', ruleIds: conversation });
    return moved;
  }

  async function scanReviewComments(target) {
    const host = H(target.repo);
    if (!host.reviewComments) return;
    const numbers = commentNumbers(target.repo, 'pr');
    const key = target.cursorKey || target.projectKey;
    if (!numbers.length) { if (getCursor(key, 'pr-review-comments')) setCursor(key, 'pr-review-comments', { since: nowIso(now()) }); return; }
    const cur = getCursor(key, 'pr-review-comments');
    if (!cur?.since) { setCursor(key, 'pr-review-comments', { since: nowIso(now()) }); return; }
    const r = await host.reviewComments({ projectDir: target.projectDir, repo: target.repo, since: cur.since, numbers });
    if (!r?.ok) return;
    let max = cur.since;
    for (const c of r.items || []) {
      if (c.updated_at && Date.parse(c.updated_at) > Date.parse(max)) max = c.updated_at;
      await handleReviewComment({ repo: target.repo, number: c.number, comment: c }, { via: 'poll' });
    }
    setCursor(key, 'pr-review-comments', { since: max });
  }

  async function finishReply(rule, event, pipelineId, status) {
    if (event.posted) return upd(event.id, { status: 'done' });
    if (status !== 'done') return fail(event, rule, 'run-failed', `the run ended ${status}`);
    const reply = await deps.replyVerdict?.(pipelineId);
    if (!reply) {
      const next = upd(event.id, { status: 'done', reason: 'no-reply' });
      notify('done', next, rule, `No reply for PR #${event.number}: the run wrote none.`);
      changed();
      return next;
    }
    const threadId = threadIdOf(event);
    const at = { projectDir: rule.projectDir, repo: event.repo, number: event.number, threadId };
    const r = await H(event.repo).replyInThread({ ...at, body: `${AUTOMATION_MARKER}\n${reply.body}` });
    if (!r?.ok) { log(`automations: reply on ${event.url}: ${r?.error || 'failed'}`); return event; }
    upd(event.id, { posted: true });
    let note = '';
    if (reply.disposition !== 'kept') {
      const st = await H(event.repo).setThreadState({ ...at, state: reply.disposition });
      if (!st?.ok) { log(`automations: thread ${threadId} on ${event.url}: ${st?.error || 'not updated'}`); note = ' The thread could not be marked.'; }
    }
    const next = upd(event.id, { status: 'done', posted: true });
    notify('done', next, rule, `Reply posted on PR #${event.number} (${reply.disposition}).${note}`);
    changed();
    return next;
  }

  const unreadCount = new Map();
  const UNREAD_LIMIT = 5;

  async function finishReview(rule, event, pipelineId) {
    if (event.posted) return upd(event.id, { status: 'done' });
    const reviews = (await deps.reviews?.(pipelineId)) || [];
    if (!reviews.length) return fail(event, rule, 'run-failed', 'the run wrote no review');
    let tail = null;
    try { tail = (await deps.conflictNote?.({ rule, event, host: H(event.repo) })) || null; }
    catch (err) { log(`automations: conflict note on ${event.url}: ${err?.message || err}`); }
    const host = { ...H(event.repo), ownLogins: (repo) => ownOf(repo) };
    const out = await postReview({ host, repo: event.repo, number: event.number, commitId: event.headSha,
      projectDir: rule.projectDir, reviews, verdictFields: reviewRuleNamesWorkflow(rule) && Boolean(rule.workflowId), tail, key: event.id });
    if (out.skipped) {
      const next = upd(event.id, { status: 'skipped', reason: out.skipped });
      notify('skipped', next, rule, `No review posted on PR #${event.number}: ${out.skipped === 'closed' ? 'it is closed' : 'a newer push replaced the head'}.`);
      changed();
      return next;
    }
    if (out.alreadyPosted) {
      const next = upd(event.id, { status: 'done', posted: true, reason: 'already-posted' });
      notify('done', next, rule, `PR #${event.number} already has a review of this head.`);
      changed();
      return next;
    }
    if (out.unread) {
      log(`automations: review on ${event.url}: ${out.error}`);
      const n = (unreadCount.get(event.id) || 0) + 1;
      if (n >= UNREAD_LIMIT) { unreadCount.delete(event.id); return fail(event, rule, 'pr-unread-stopped'); }
      unreadCount.set(event.id, n);
      return upd(event.id, { reason: 'pr-unread' });
    }
    unreadCount.delete(event.id);
    if (!out.ok) { log(`automations: review on ${event.url}: ${out.error}`); return event; }
    try { await deps.conflictPosted?.({ rule, event, tail }); } catch (err) { log(`automations: offer memory on ${event.url}: ${err?.message || err}`); }
    if (out.vote?.ok === false) log(`automations: review on ${event.url}: the request for changes was not recorded: ${out.vote.error}`);
    const next = upd(event.id, { status: 'done', posted: true, reason: null });
    notify('done', next, rule, out.changesRequested ? `Review posted on PR #${event.number}, changes requested.` : `Review posted on PR #${event.number}.`);
    changed();
    return next;
  }

  async function replyThread(rule, event, ev) {
    try {
      const t = await H(ev.repo).reviewThread({ projectDir: rule.projectDir, repo: ev.repo, number: ev.number, threadId: threadIdOf(event) });
      if (!t?.ok) return { error: t?.error || 'could not read the review thread' };
      const comments = t.thread?.comments || [];
      const own = await ownOf(ev.repo);
      const first = comments[0];
      const postedIds = postedCommentIds(ev.repo, comments.map((x) => x?.id));
      if (threadIsWorcas(ev.repo, first, own) && first?.id != null) postedIds.add(String(first.id));
      return { text: threadText(t.thread, { ownLogins: own.logins, filter: rule.filter, postedIds }) };
    } catch (err) { return { error: err?.message || 'could not read the review thread' }; }
  }

  function pausedReview(rule, event, pipelineId, status) {
    if ((event.phase && event.phase !== 'reply') || rule.action !== 'review') return event;
    if (!reviewRuleNamesWorkflow(rule) && event.status !== 'paused') return event;
    if ((status === 'paused') === (event.status === 'paused')) return event;
    if (status !== 'paused') {
      const next = upd(event.id, { status: 'running', reason: null });
      changed();
      return next;
    }
    let p = null;
    try { p = deps.pipelinePause?.(pipelineId) || null; } catch {}
    const reason = p?.detail ? `${p.reason}: ${String(p.detail).slice(0, 300)}` : (p?.reason || 'paused');
    const next = upd(event.id, { status: 'paused', reason });
    notify('paused', next, rule, `${event.phase === 'reply' ? 'Reply on' : 'Review of'} PR #${event.number} paused: ${reason.replace(/\.$/, '')}.`);
    changed();
    return next;
  }

  return { handlePrComment, handleReviewComment, scanReviewComments, replyThread, finishReply, finishReview, pausedReview };
}
