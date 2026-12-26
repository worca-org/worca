// src/core/run-merge-bases.mjs — what a live run's diff is measured from. When an agent merges its base branch into the
// run's branch, or rebases onto it, the commits that came in are not the run's work: the diff base moves so that they
// are not counted as such.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
import { resolve } from 'node:path';
import { appendAudit } from './runs/run-record.mjs';
import {
  defaultBranchRef, commitOf, autoMergeBase, newestBaseIn, isAncestor, diffLineCount, worktreeHead, pinDiffBase,
  dropDiffBaseRefs,
} from './worktree.mjs';
import { serialQueue } from './graph/human-evidence.mjs';

/** The names of the refs that count as a member's base: the ref a conflict run was told to merge, the run's source
 *  branch, the repository's default branch, and each one's remote-tracking copy. A merge of a commit one of these
 *  contains, or a rebase onto one, brings in work that is not the run's own. Short names, as `git` resolves them. */
export async function baseRefNames(host, key, rec) {
  const remote = (typeof rec?.sync?.remote === 'string' && rec.sync.remote) || 'origin';
  if (!host._defaultBranches) host._defaultBranches = new Map();
  if (!host._defaultBranches.has(key)) {
    const dir = resolve(host.memberByKey?.get(key)?.projectDir || host.projectDir || '.');
    host._defaultBranches.set(key, (await defaultBranchRef(dir).catch(() => null))?.branch || null);
  }
  const def = host._defaultBranches.get(key);
  const names = [rec?.mergeIn?.ref, ...Object.keys(rec?.baseRefs || {})];
  for (const b of [rec?.source, def]) if (typeof b === 'string' && b) names.push(`${remote}/${b}`, b);
  return [...new Set(names.filter((n) => typeof n === 'string' && n && !n.startsWith('-')))];
}

/** `{name: sha}` of the member's base refs at setup (recorded as `baseRefs`), for _baseTips after a fetch. */
export async function baseRefsNow(host, key, dir, rec) {
  const out = {};
  for (const ref of await host._baseRefNames(key, rec)) {
    const sha = await commitOf(dir, ref);
    if (sha) out[ref] = sha;
  }
  return out;
}

/** `{ref, sha}` for every base ref of the member: its sha now and its sha at the run's start (`baseRefs`,
 *  `mergeIn.at`), so a fetch either side of a merge or rebase never hides it. */
export async function baseTips(host, key, dir, rec) {
  const tips = [];
  const seen = new Set();
  const add = (ref, sha) => { if (sha && !seen.has(sha)) { seen.add(sha); tips.push({ ref, sha }); } };
  for (const ref of await host._baseRefNames(key, rec)) {
    add(ref, await commitOf(dir, ref));
    add(ref, rec?.baseRefs?.[ref] || (ref === rec?.mergeIn?.ref ? rec.mergeIn.at : null));
  }
  return tips;
}

/** git's own merge of `ours` and `theirs` (autoMergeBase), cached per pair: deterministic, so a cache miss after a
 *  restart rebuilds the same commit. */
export async function autoMergeOf(host, dir, key, ours, theirs) {
  if (!host._mergeBaseCache) host._mergeBaseCache = new Map();
  const ck = `${ours}:${theirs}`;
  let w = host._mergeBaseCache.get(ck) || null;
  if (!w) {
    w = await autoMergeBase(dir, { ours, theirs, pipelineId: host.pipeline?.id, key });
    if (w) host._mergeBaseCache.set(ck, w);
  }
  if (!w) {
    // git < 2.38 or any failure: the caller keeps the current base.
    if (!host._mergeBaseWarned) host._mergeBaseWarned = new Set();
    if (!host._mergeBaseWarned.has(ck)) {
      host._mergeBaseWarned.add(ck);
      host._log('worktree', 'warn', `${key}: git could not build its own merge of ${String(ours).slice(0, 10)} and ${String(theirs).slice(0, 10)}; keeping diff base ${String(host.checkpointRefs[key] || '').slice(0, 10)}`);
    }
  }
  return w;
}

/**
 * The diff base a member's checkout should be measured from now, so base-branch commits the branch picked up
 * during the run never count as its work. The rule is GitHub's (a pull request is measured from the newest base
 * commit its head contains), kept to the run's own start: `start` is where the checkout stood when the run began
 * (`startHead`, else a fresh branch's `baseSha`, else the recorded base), `onto` the newest base commit in HEAD's (or
 * MERGE_HEAD's) history that the start does not have (newestBaseIn over _baseTips). How it got there does not matter.
 * - No such commit: the recorded start (`diffBase` / `baseSha`): a reused branch keeps its fork point.
 * - The start is an ancestor of `onto` (a fast-forward, or a merge into a branch cut from that base): `onto`.
 * - Otherwise git's own merge of the start and `onto`, conflict markers included, so the run's work and its conflict
 *   resolution count and the base's commits do not. When the start has left HEAD's history (a rebase or reset), the
 *   base is whichever is closer to HEAD: that merge or `onto` itself (what the start carried and the result dropped
 *   is not counted as removed).
 * null = keep the current base (git could not build the merge, or the start left the branch with no base commit).
 */
export async function diffBasePlan(host, key, dir, rec, { head, mergeHead, recordedBase }) {
  const start = rec.startHead || rec.baseSha || recordedBase;
  const tips = await host._baseTips(key, dir, rec);
  const r = await newestBaseIn(dir, { heads: [head, mergeHead].filter(Boolean), start, tips });
  const inHistory = await isAncestor(dir, start, head);
  if (!r) {
    if (inHistory) return { want: recordedBase, base: null };
    if (!host._mergeBaseWarned) host._mergeBaseWarned = new Set();
    const wk = `rebase:${head}`;
    if (!host._mergeBaseWarned.has(wk)) {
      host._mergeBaseWarned.add(wk);
      host._log('worktree', 'warn', `${key}: the run's start ${String(start).slice(0, 10)} left the branch and it holds no newer base commit; keeping diff base ${String(host.checkpointRefs[key] || recordedBase).slice(0, 10)}`);
    }
    return null;
  }
  const base = { onto: r.onto, ref: r.ref, start, rebased: !inHistory, merged: false };
  if (await isAncestor(dir, start, r.onto)) return { want: r.onto, base };
  const w = inHistory ? await host._autoMergeOf(dir, key, start, r.onto) : await host._autoMergeOf(dir, key, r.onto, start);
  if (!w) return null;
  if (inHistory) return { want: w.sha, base: { ...base, merged: true } };
  const [a, b] = await Promise.all([diffLineCount(dir, w.sha, head), diffLineCount(dir, r.onto, head)]);
  return (a != null && (b == null || a <= b)) ? { want: w.sha, base: { ...base, merged: true } } : { want: r.onto, base };
}

/**
 * Move each git member's diff base (`checkpointRefs[key]`) to what _diffBasePlan says, so the live diff, the step
 * credit and results.json count only the run's own work when its branch merged or rebased onto a base branch
 * during the run. `rec.diffBase` / `rec.baseSha` are never overwritten, so the plan is recomputed from the same
 * record after a restart. Recomputed only when HEAD or MERGE_HEAD changed. Serialized on `_mergeBaseQueue`
 * (live-diff polls race step-end measurements); one audit line per move. Never throws.
 * @returns {Promise<Set<string>>} the member keys whose base changed
 */
export async function refreshMergeBases(host) {
  const todo = [];
  for (const [key, dir] of host.workDirs.entries()) {
    const rec = host._diffBaseRecord(key);
    if (!rec?.worktreeDir || host._memberWorkMode(key) !== 'git' || !(rec.diffBase || rec.baseSha)) continue;
    if (!(rec.startHead || rec.baseSha || rec.mergeIn?.ref)) continue;   // a reused branch's record from before startHead
    todo.push([key, dir]);
  }
  if (!todo.length) return new Set();
  // Why: Live-diff polls run beside a step's end: two at once could put an older base back.
  if (!host._mergeBaseQueue) host._mergeBaseQueue = serialQueue();
  return host._mergeBaseQueue(() => host._refreshMergeBasesNow(todo)).catch(() => new Set());
}

export async function refreshMergeBasesNow(host, todo) {
  const s = (x) => String(x).slice(0, 10);
  if (!host._diffBaseSeen) host._diffBaseSeen = new Map();     // key → `head:MERGE_HEAD` last planned
  const changed = new Set();
  for (const [key, dir] of todo) {
    try {
      const rec = host._diffBaseRecord(key);
      const recordedBase = rec?.diffBase || rec?.baseSha || null;
      if (!recordedBase) continue;
      const head = await worktreeHead(dir);
      if (!head) continue;                                 // the checkout is gone (teardown): the base is frozen
      const mergeHead = await commitOf(dir, 'MERGE_HEAD');
      const seenAs = `${head}:${mergeHead || ''}`;
      if (host._diffBaseSeen.get(key) === seenAs) continue;
      const plan = await host._diffBasePlan(key, dir, rec, { head, mergeHead, recordedBase });
      host._diffBaseSeen.set(key, seenAs);
      if (!plan) continue;
      const { want, base } = plan;
      if (base?.merged && !base.rebased) host._setAutoMergeRecord(key, { sha: want, ours: base.start, theirs: base.onto, ref: base.ref });
      else host._setAutoMergeRecord(key, null);
      if (want === host.checkpointRefs[key]) continue;
      const was = host.checkpointRefs[key];
      host.checkpointRefs[key] = want;
      host._baseMovedSinceCursor = new Set([...(host._baseMovedSinceCursor || []), key]);
      changed.add(key);
      if (want !== recordedBase && host.pipeline?.id) await pinDiffBase(dir, host.pipeline.id, key, want);
      let line;
      if (want === recordedBase || !base) {
        line = `Diff base for \`${key}\` moved back to \`${s(recordedBase)}\`: the branch holds no base-branch commit newer than the run's start.`;
      } else if (base.merged && !base.rebased) {
        line = `Diff base for \`${key}\` moved to git's own merge of the run's start \`${s(base.start)}\` and \`${s(base.onto)}\` (\`${base.ref}\`), the newest base commit on the branch: \`${s(want)}\`. Base-branch commits do not count; the conflict resolution and the run's own work do.`;
      } else {
        line = `Diff base for \`${key}\` moved to \`${s(want)}\`: the branch ${base.rebased ? 'was rebased or reset' : 'moved'} onto \`${base.ref}\` at \`${s(base.onto)}\`${want === base.onto ? '' : ' (git\'s own replay of the run\'s start onto it)'}. Base-branch commits do not count; the conflict resolution and the run's own work do.`;
      }
      if (was && host.pipeline?.dir) await appendAudit(host.pipeline.dir, line);
    } catch (err) {
      host._log('worktree', 'warn', `${key}: diff base refresh failed: ${err?.message || err}`);
    }
  }
  if (changed.size) {
    host._mirrorPrimaryCheckpoint();
  }
  return changed;
}

/** Teardown: drop the gc pin of a member's synthetic diff base (results.json is frozen by now). Best-effort. */
export async function dropMergeBaseRef(host, key) {
  if (!host.pipeline?.id) return;
  const dir = resolve(host.memberByKey?.get(key)?.projectDir || host.projectDir);
  await dropDiffBaseRefs(dir, host.pipeline.id, key).catch(() => 0);
}
