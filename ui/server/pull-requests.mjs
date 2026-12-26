// ui/server/pull-requests.mjs — a run's pull request: which remotes it uses, the refusals, the create itself, and the one
// request of a chain or a sequence.
import { readPipeline, readPipelineByKey, readPipelineStateById } from '../../src/core/runs/run-lookup.mjs';
import {
  persistPrState, readPrState, persistMemberPrState, readMemberPrStates, readPipelineExtras, appendAuditById,
} from '../../src/core/runs/run-record.mjs';
import { isTestPipeline, findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { byActor } from '../../src/core/identity.mjs';
import { readPrRemotePrefs } from '../../src/core/config.mjs';
import { TRY_NEVER_SHIPS_TEXT } from '../../src/core/workflow-tests/start.mjs';
import { fetchRemote, isSafeRemoteName, scrubGitText, scrubGitTail } from '../../src/core/git-sync.mjs';
import { SHIP_MODES } from '../../src/shared/ship-modes.mjs';
import { draftReleasesOnMerge } from '../../src/core/draft-release.mjs';
import {
  pushBranch, createPr, listRemotes, listRemoteBranches, prBaseBranch, sameRepo, readPrBody, editPrBody, prProviderFor, anyPrHost, issueClosingLine,
  promptIssueRefLine, parseGithubIssueUrl,
} from '../../src/core/git-info.mjs';
import { prNumberFromUrl } from '../../src/core/forge.mjs';
import { setWatch } from '../../src/core/pr-watch.mjs';
import { workItemIdFromSourceRef } from '../../src/core/pr/azure.mjs';
import { runSummary } from '../../src/core/run-sequence-pr.mjs';
import { prAutoFinisher, commitFailedReason, noWorkReason, uncommittedMember, NO_WORK } from '../../src/core/pr-auto-finish.mjs';
import { SEQUENCE_ID_RE, readRunSequence } from '../../src/core/run-sequences.mjs';
import { memberRunNumber } from '../../src/shared/run-sequence-words.mjs';
import {
  workspaceMembers as prStateMembers, memberPrTarget, relatedPrsBlock, withRelatedPrsBlock, createPrWithDraftRetry,
} from '../../src/core/workspace-prs.mjs';
import { listRunGroups } from '../../src/core/run-groups.mjs';
import { WORKSPACE_KEY_RE } from '../../src/core/workspaces.mjs';
import { latestChecklist, checklistMarkdown, CHECKLIST_PR_MARKER } from '../../src/shared/review/checklist.mjs';
import { PROJECT_KEY_RE, NO_PROJECT_KEY } from '../../src/core/store.mjs';
import { announcePrOpened } from '../../src/core/sources.mjs';
import { chainBaseBranchesOf, runChains, stackedPrBaseOf } from '../../src/core/scheduler.mjs';
import { badRequest, sendError } from '../routes/http.mjs';

export function createPullRequests(ctx) {
// ── One ship flow (slice 2): a Run-after chain ships through Create PR ───────────────────────────────────────────
const CHAIN_SHIPPING = new Set();   // chain ids with a ship in flight
const NO_PR_HOST = 'No pull request host is available: install the GitHub CLI (gh), set WORCA_ADO_TOKEN for Azure DevOps, WORCA_BB_TOKEN for Bitbucket, or WORCA_BB_SERVER_HOSTS + WORCA_BB_SERVER_TOKEN for a Bitbucket Server';
const livePr = (pid) => { const pr = readPrState(pid); return !!(pr && pr.url && pr.state !== 'CLOSED'); };
/** After a chain or group ship, done or stopped part-way: Watch PR on each PR it made (when asked), then repaint. */
function settleShipped(opened, watch, actor) {
  if (watch) {
    for (const p of opened) {
      try { setWatch({ prUrl: p.url, pipelineId: p.pipelineId, memberKey: '', pushRemote: p.pushRemote, enabled: true, enabledBy: actor }); }
      catch (err) { console.error(`[worca-ui] watch after ship failed: ${err?.message || err}`); }
    }
  }
  if (opened.length) ctx.emitChanged('pipelines-changed', 'updated');
}
/** One ship flow (D6, D7): a Run-after chain ships as one PR per run (stacked) or one PR from its last run. → { status, body } */
async function shipChainNow(chainId, mode, { actor = null, title = null, body = '', draft = false, watch = false } = {}) {
  if (!SHIP_MODES.includes(mode)) return { status: 400, body: { error: 'mode must be stacked or one' } };
  if (SEQUENCE_ID_RE.test(chainId)) return shipSequenceNow(chainId, mode, { actor, title, body, draft, watch });
  const chain = runChains({ keepDone: 'all' }).find((c) => c.id === chainId);
  if (!chain) return { status: 404, body: { error: 'unknown chain' } };
  if (!chain.members.every((m) => m.state === 'done' && m.pipelineId)) return { status: 409, body: { error: 'every run in the chain must be done before it ships' } };
  const todo = chain.members.filter((m) => !livePr(m.pipelineId));
  if (!todo.length) return { status: 409, body: { error: 'every run in the chain already has a PR' } };
  // Before any PR: a run with no branch of its own (a workspace or Folder run) would stop the ship part-way.
  const lost = todo.findIndex((m) => !m.canPr);
  if (lost >= 0) return { status: 409, body: { error: `run ${chain.members.indexOf(todo[lost]) + 1} has no branch to ship: create its PR from its own page` } };
  if (mode === 'one') {
    if (todo.length !== chain.members.length) return { status: 409, body: { error: 'a run in this chain already has a PR: create one PR per run' } };
    if (chain.members.some((m, i) => i > 0 && m.after !== i)) return { status: 409, body: { error: 'a chain that forks ships as one PR per run' } };
    // One is the last run's branch: it holds every run's work only when each run started from the one before it.
    if (chain.members.some((m, i) => i > 0 && (!m.stacks || m.projectKey !== chain.members[0].projectKey))) {
      return { status: 409, body: { error: "a run in this chain does not start from the previous run's branch: create one PR per run" } };
    }
  }
  if (!(await anyPrHost())) return { status: 409, body: { error: NO_PR_HOST } };
  if (CHAIN_SHIPPING.has(chainId)) return { status: 409, body: { error: 'this chain is already shipping' } };
  CHAIN_SHIPPING.add(chainId);
  try {
    const opened = [];
    if (mode === 'stacked') {
      // Why: One at a time: each pull request needs the previous run's branch on the remote as its base.
      for (const m of todo) {                           // chain order = merge order: each base is the run before it
        const r = await openMemberPr(m.pipelineId, { actor });
        if (!r.ok) {
          settleShipped(opened, watch, actor);           // the PRs made before the failure are watched and shown
          return { status: r.status || 500, body: { error: `could not create run ${chain.members.indexOf(m) + 1}'s PR: ${scrubGitText(r.error)}. Create PR again to continue.`, prs: opened.map((p) => p.url) } };
        }
        opened.push({ url: r.pr.url, pipelineId: m.pipelineId, pushRemote: r.pushRemote || 'origin' });
      }
    } else {
      const last = chain.members[chain.members.length - 1];
      const state = readPipelineStateById(last.pipelineId);
      const target = state ? prTargetFor(state) : { error: 'the last run has no state' };
      if (target.error || !target.repoDir || !target.feature) return { status: 409, body: { error: target.error || 'the last run has no branch to ship' } };
      const base = chainRootFor(last.pipelineId, target);
      if (!base) return { status: 409, body: { error: 'the chain has no base branch' } };
      const r = await createRunPr({ id: last.pipelineId, state, target, base, title, description: body, draft, actor, preamble: false });
      if (!r.ok) return { status: r.status || 500, body: { error: scrubGitText(r.error) } };
      // The one PR is every run's PR: the rows show its chip, prCount reads 1, and One stays disabled afterwards.
      for (const m of chain.members) {
        if (m === last) continue;
        persistPrState(m.pipelineId, { url: r.pr.url, number: r.pr.number ?? null, state: r.pr.state || 'OPEN' });
        appendAuditById(m.pipelineId, `Shipped with its chain as one PR${byActor(actor)}: ${r.pr.url}`, { actor });
      }
      opened.push({ url: r.pr.url, pipelineId: last.pipelineId, pushRemote: r.pushRemote || 'origin' });
    }
    settleShipped(opened, watch, actor);
    return { status: 200, body: { ok: true, mode, prs: opened.map((p) => p.url) } };
  } finally { CHAIN_SHIPPING.delete(chainId); }
}
/** The finisher's two probes a sequence group reads: its one PR is being opened, and a run's own settle is still working. */
function sequencePrProbes() {
  return {
    prOpening: (sid) => !!prAutoFinisher()?.isOpeningSequence?.(sid),
    prSettling: (rid) => !!prAutoFinisher()?.isSettlingRun?.(rid),
  };
}

/**
 * A run sequence that will not open its own pull request ships through the chain route: one PR per run that kept a branch
 * (stacked, as the finisher's own stacked path) or one PR from the last kept branch into the source branch. Every refusal
 * writes nothing. → { status, body }
 */
async function shipSequenceNow(id, mode, { actor, title, body, draft, watch }) {
  const group = listRunGroups({ live: ctx.liveAskOf, finishing: ctx.isFinishingRun, ...sequencePrProbes() }).find((g) => g.id === id && g.kind === 'sequence');
  const view = readRunSequence(id, { live: ctx.liveAskOf, isLive: ctx.isFinishingRun });
  if (!group || !view) return { status: 404, body: { error: 'unknown chain' } };
  if (view.members.some((m) => !['done', 'skipped', 'canceled'].includes(m.state))) {
    return { status: 409, body: { error: 'every run in the sequence must be done or skipped before it ships' } };
  }
  if (view.stop) return { status: 409, body: { error: 'this run sequence is stopped: skip or retry its stopped run first' } };
  if (group.pr.opensItself) return { status: 409, body: { error: 'this run sequence opens its own pull request' } };
  const kept = group.members.filter((m) => m.canPr);
  if (!kept.length) return { status: 409, body: { error: 'no run kept a branch to ship' } };
  const todo = kept.filter((m) => !livePr(m.pipelineId));
  if (!todo.length) return { status: 409, body: { error: 'every run in the chain already has a PR' } };
  const numberOf = (pid) => { const vm = view.members.find((m) => m.run === pid); return vm ? memberRunNumber(view, vm) ?? vm.position : '?'; };
  if (mode === 'one') {
    if (todo.length !== kept.length) return { status: 409, body: { error: 'a run in this chain already has a PR: create one PR per run' } };
    const dirty = uncommittedMember(view.members, readPipelineStateById);
    if (dirty) return { status: 409, body: { error: `run ${numberOf(dirty.run)} kept uncommitted work, so the last branch does not hold every run's work: create one PR per run` } };
  }
  if (mode === 'stacked') {
    // The finisher's own gate (commit failed, no commits), before any PR: a refusal never leaves a half-shipped stack.
    for (const m of todo) {
      const st = readPipelineStateById(m.pipelineId);
      const reason = commitFailedReason(st) || await noWorkReason(st).catch((err) => err.message);
      if (reason) return { status: 409, body: { error: `run ${numberOf(m.pipelineId)} cannot get a pull request: ${reason}. Create its PR from its own page.` } };
    }
  }
  if (!(await anyPrHost())) return { status: 409, body: { error: NO_PR_HOST } };
  if (CHAIN_SHIPPING.has(id)) return { status: 409, body: { error: 'this chain is already shipping' } };
  CHAIN_SHIPPING.add(id);
  try {
    const opened = [];
    if (mode === 'stacked') {
      for (const m of todo) {
        const r = await openMemberPr(m.pipelineId, { actor });
        if (!r.ok) {
          settleShipped(opened, watch, actor);
          return { status: r.status || 500, body: { error: `could not create run ${numberOf(m.pipelineId)}'s PR: ${scrubGitText(r.error)}. Create PR again to continue.`, prs: opened.map((p) => p.url) } };
        }
        opened.push({ url: r.pr.url, pipelineId: m.pipelineId, pushRemote: r.pushRemote || 'origin' });
      }
      settleShipped(opened, watch, actor);
    } else {
      // Watch PR is set here, not by the opener: the opener's own watch is the finisher's, this one is the person's choice.
      const r = await ctx.openSequencePr(view, { actor, draft, title: title || '', description: body || '', watch });
      if (!r.ok) return { status: r.error === NO_WORK ? 409 : 500, body: { error: scrubGitText(r.error) } };
      opened.push({ url: r.url });
      ctx.emitChanged('pipelines-changed', 'updated');
    }
    return { status: 200, body: { ok: true, mode, prs: opened.map((p) => p.url) } };
  } finally { CHAIN_SHIPPING.delete(id); }
}

/** The draft release pass, at boot and on the hourly until-pr timer (it polls the forge itself). */
function releasesPass() {
  return draftReleasesOnMerge()
    .then((out) => {
      if (!out) return;
      if (out.created.length || out.failed.length) ctx.emitChanged('pipelines-changed', 'updated');
    })
    .catch((err) => console.error(`[worca-ui] draft releases: ${err?.message || err}`));
}

// ---------------------------------------------------------------------------
// PR remotes (fork support). The ship-it dialog picks (1) the remote the feature
// branch is pushed to and (2) the remote whose repo the PR is opened in — GitHub's
// "compare across forks". Names are user-defined, so nothing is special-cased
// beyond fallbacks: the project's remembered choice (when those remotes still
// exist) -> `upstream` for the base when one exists -> `origin` -> first remote.
// ---------------------------------------------------------------------------
function defaultPrRemotes(remotes, remembered) {
  const names = remotes.map((r) => r.name);
  const has = (n) => !!n && names.includes(n);
  const first = names[0] || null;
  const pushRemote = has(remembered?.pushRemote) ? remembered.pushRemote : (has('origin') ? 'origin' : first);
  const baseRemote = has(remembered?.baseRemote) ? remembered.baseRemote
    : (has('upstream') ? 'upstream' : (has('origin') ? 'origin' : first));
  return { pushRemote, baseRemote };
}

// The push and base remotes of POST /api/pr and Publish branch. A named remote must exist in
// the repo's real remote list (never trusted from the body); unnamed ones take the dialog's
// defaults. With no usable remote list (no remotes, unparseable URLs) the legacy argv
// applies: push `origin`, no --repo, bare head. A git failure is only fatal when the body
// actually names a remote (otherwise legacy argv, as before).
// -> { remotes, pushRemote, baseRemote, pushR, baseR } | { status, error }
async function pickPrRemotes(body, repoDir) {
  const named = (v) => !(v === undefined || v === null || v === '');
  const rl = await listRemotes(repoDir);
  if (!rl.ok && (named(body.pushRemote) || named(body.baseRemote))) {
    return { status: 500, error: `git remote failed: ${scrubGitText(rl.error)}` };
  }
  const remotes = rl.ok ? rl.remotes : [];
  const byName = new Map(remotes.map((r) => [r.name, r]));
  const pick = (field, label) => {
    const v = body[field];
    if (!named(v)) return { name: null };
    if (typeof v !== 'string' || !byName.has(v.trim())) {
      return { error: `unknown ${label} remote: ${String(v).slice(0, 80)}` };
    }
    return { name: v.trim() };
  };
  const pushPick = pick('pushRemote', 'push');
  if (pushPick.error) return { status: 400, error: pushPick.error };
  const basePick = pick('baseRemote', 'base');
  if (basePick.error) return { status: 400, error: basePick.error };
  const defaults = defaultPrRemotes(remotes, readPrRemotePrefs(repoDir));
  const pushRemote = pushPick.name || defaults.pushRemote || 'origin';
  const baseRemote = basePick.name || defaults.baseRemote || 'origin';
  return { remotes, pushRemote, baseRemote, pushR: byName.get(pushRemote) || null, baseR: byName.get(baseRemote) || null };
}

// Azure DevOps, Bitbucket and a self-hosted Bitbucket Server (for now) cannot open a PR between forks: the provider's
// forkRefusal is the refusal text when the branch would be pushed to another repo than such a base remote (checked
// BEFORE anything is pushed). GitHub has none.
function forkPrRefusal(pushR, baseR) {
  const refuse = prProviderFor(baseR).forkRefusal;
  return refuse && pushR && !sameRepo(pushR, baseR) ? refuse(baseR) : null;
}

// A PR route's store key: a project key (PROJECT_KEY_RE, already imported from
// store.mjs — the same literal the route inlined), or a workspace composite
// `workspaces/<wks-…>` (the key the History UI carries for workspace rows;
// readPipelineByKey accepts it).
function isPrStoreKey(key) {
  return PROJECT_KEY_RE.test(key)
    || (key.startsWith('workspaces/') && WORKSPACE_KEY_RE.test(key.slice('workspaces/'.length)));
}

// The ONE repo a PR route acts on: the run's own project, or — for a workspace run —
// the member named by `memberKey` (required: a workspace row is also reachable through
// its primary member's project key, see lookupPipelineRow, and must never silently
// ship the primary). Returns { repoDir, feature, source, memberKey, memberName } or
// { error } (the caller maps it: 400 for create/remotes, UNKNOWN for mergeable).
function prTargetFor(state, memberKey) {
  if (state.target !== 'workspace') {
    // P3: a run without a project has no repository (its projectDir is its own work folder)
    if (state.projectKey === NO_PROJECT_KEY) return { repoDir: null, feature: null, source: null, memberKey: null, memberName: null };
    return { repoDir: state.projectDir || null, feature: (!state.branch?.branchDeleted && state.branch?.feature) || null,   // 07-3 C14: a dropped branch is gone
      source: state.branch?.source || null, memberKey: null, memberName: null };
  }
  const t = memberPrTarget(state, memberKey);
  return t.ok ? t.target : { error: t.error };
}

// Resolve a pipeline for the PR routes (store key first, else project dir) from a
// body or a query object. Writes the error response itself and returns null.
// (/api/pr/mergeable keeps its own copy: its bad-key/not-found cases answer 200
// UNKNOWN, not 404.)
async function resolvePrPipeline(src, res) {
  const id = typeof src.id === 'string' ? src.id.trim() : '';
  if (!id) { badRequest(res, 'id is required'); return null; }
  let state = null;
  try {
    if (typeof src.projectKey === 'string' && src.projectKey.trim()) {
      const key = src.projectKey.trim();
      if (!isPrStoreKey(key)) {
        res.status(404).json({ error: 'pipeline not found' });
        return null;
      }
      const data = await readPipelineByKey(key, id);
      state = data && data.state;
    } else {
      const projectDir = ctx.resolveProjectDir(src.projectDir);
      if (!projectDir) { badRequest(res, 'projectDir or projectKey is required'); return null; }
      const data = await readPipeline(projectDir, id);
      state = data && data.state;
    }
  } catch (err) {
    sendError(res, err);
    return null;
  }
  if (!state) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  if (isTestPipeline(state.id || id)) { res.status(409).json({ error: TRY_NEVER_SHIPS_TEXT }); return null; }   // 3a D45: every push, PR and publish route
  return { id, state };
}

// The run's task-source URL (pipelines.source_ref.url), read narrowly for the PR routes —
// rowToState does not map source_ref (same read as metrics/record.mjs#readSource). null when absent.
function runSourceUrl(pipelineId) {
  let row;
  try { row = findPipelineRowById(pipelineId); } catch { return null; }
  if (!row || !row.source_ref) return null;
  try { const meta = JSON.parse(row.source_ref); return typeof meta?.url === 'string' ? meta.url : null; } catch { return null; }
}

/**
 * The GitHub issue a run's PR closes on merge ({ slug, number }), else null: the run came from a
 * GitHub issue and the base remote is not Azure DevOps or Bitbucket (a Closes line means nothing there). In a
 * workspace run only the member whose base repo IS the issue's repo closes it — every member's PR
 * carrying the line would close the issue at the first merge. Also the dialog's "Will close" line.
 */
function runSourceIssue(pipelineId, { baseRemote = null, memberKey = null } = {}) {
  const i = parseGithubIssueUrl(runSourceUrl(pipelineId));
  if (!i) return null;
  if (baseRemote && prProviderFor(baseRemote).rest) return null;
  const slug = `${i.owner}/${i.repo}`;
  if (memberKey && String(baseRemote?.slug || '').toLowerCase() !== slug.toLowerCase()) return null;
  return { slug, number: i.number };
}

/** A run's chain without its own branch (GET /api/pr/remotes' `chain`, unmapped): the walked chain, else its source. */
function chainOf(pipelineId, target) {
  const walked = chainBaseBranchesOf(pipelineId);
  return (walked.length ? walked : (target.source ? [target.source] : [])).filter((b) => b !== target.feature);
}
/** The chain root: where a whole chain (One) or its first run merges. null = no base. */
function chainRootFor(pipelineId, target) { return chainOf(pipelineId, target)[0] || null; }
/** A chained run's own PR base: stacked on the previous run's branch until that run's PR merges; the root otherwise. */
function stackedBaseFor(pipelineId, target) {
  const chain = chainOf(pipelineId, target);
  try { return stackedPrBaseOf(pipelineId, chain) || chain[0] || null; } catch { return chain[0] || null; }
}
/** One ship flow: a member's own PR, ready for review, on its stacked base (chain runs and stacked sequence members). */
async function openMemberPr(pipelineId, { actor = null, draft = false, onDraftFallback = null } = {}) {
  const had = readPrState(pipelineId);
  if (had && had.url && had.state !== 'CLOSED') return { ok: true, existed: true, pr: had };   // once only
  const state = readPipelineStateById(pipelineId);
  if (!state || !state.projectDir) return { ok: false, status: 409, error: 'the run has no project' };
  const target = prTargetFor(state);
  if (target.error || !target.repoDir || !target.feature) return { ok: false, status: 409, error: target.error || 'the run has no branch to ship' };
  const base = stackedBaseFor(pipelineId, target);
  if (!base) return { ok: false, status: 409, error: 'the run has no base branch' };
  const summary = runSummary(readPipelineExtras, pipelineId);
  const out = await createPrWithDraftRetry(createRunPr, { id: pipelineId, state, target, base, actor, draft, ...(summary ? { description: summary } : {}) }, onDraftFallback);
  if (!out.ok) appendAuditById(pipelineId, `Could not create the run's PR: ${out.error}`);
  return out;
}

/**
 * The pull request part of Ship it, shared by POST /api/pr and the ship flows: branch info, remotes, forge,
 * push, body, createPr, persist, audit. Never writes a response; the caller does its own checks (the Chat card rule)
 * first. `remotes` is the dialog's choice ({pushRemote, baseRemote}); `{}` falls back to the saved prefs
 * (pickPrRemotes).
 * @returns {Promise<{ok:false, status:number, error:string, kind?:string, forge?:string}
 *   |{ok:true, pr, newDraft:boolean, remotes, pushRemote, baseRemote, repo, headOwner, baseR, pipelineIdForPr}>}
 */
async function createRunPr({ id, state, target, base, memberKey = null, remotes: chosen = {}, description = '',
  draft = false, actor = null, title = null }) {
  // Why: The ship flows skip the routes' own check: without this one a test try could be pushed.
  if (isTestPipeline(id)) return { ok: false, status: 409, error: TRY_NEVER_SHIPS_TEXT };   // 3a D45: also from the ship flows
  const { repoDir, feature, source } = target;
  if (!repoDir || !feature || !source) return { ok: false, status: 400, error: 'pipeline has no branch info to create a PR' };
  const picked = await pickPrRemotes(chosen, repoDir);
  if (picked.error) return { ok: false, status: picked.status, error: picked.error };
  const { remotes, pushRemote, baseRemote, pushR, baseR } = picked;
  if (!remotes.length && (await listRemotes(repoDir)).ok) return { ok: false, status: 409, error: 'This project has no git remote, so there is nowhere to create a PR. Link a remote on its project page, or merge the branch locally.' };
  // A remote-tracking source (`origin/dev`) names the branch `dev` on the remote.
  base = await prBaseBranch(repoDir, base, remotes.map((r) => r.name));
  // Always target the chosen base repo explicitly (gh's default-repo guess prefers
  // a remote named upstream over origin); use the owner:branch head only when the
  // branch lives in a different repository than the PR (gh matches by head label).
  const repo = baseR?.slug || null;
  const crossRepo = !!(pushR?.slug && baseR?.slug && !sameRepo(pushR, baseR));
  const headOwner = crossRepo ? pushR.owner : null;

  // The base remote's forge opens the PR (no base remote: GitHub's gh, as before). Its own
  // reason when it cannot; an Azure fork is refused BEFORE anything is pushed.
  const provider = prProviderFor(baseR);
  const avail = await provider.available();
  if (!avail.ok) return { ok: false, status: 409, error: avail.reason, forge: provider.forge };
  const refusal = forkPrRefusal(pushR, baseR);
  if (refusal) return { ok: false, status: 422, error: refusal, kind: 'unsupported' };
  // A base the base remote does not have (a run started from a branch that was never pushed) would
  // push the head, then fail on GitHub's "Base sha can't be blank". Refuse first, naming the fix.
  // Judged on a fresh fetch only: when the fetch fails, the forge's own answer stands as before.
  if (baseR && isSafeRemoteName(baseR.name)) {
    const f = await fetchRemote(repoDir, { remote: baseR.name, maxAgeMs: 0 });
    const rb = f.ok ? await listRemoteBranches(repoDir, [baseR.name]) : null;
    if (rb?.ok && !rb.byRemote[baseR.name].includes(base)) {
      return { ok: false, status: 409, error: `the base branch ${base} is not on ${baseR.name}: push it there first, or pick a base branch that is` };
    }
  }

  // Push (idempotent) -> create PR. All args are passed as an argv array (no shell), so
  // branch/remote/source names cannot inject.
  const pushed = await pushBranch(repoDir, feature, pushRemote);
  if (!pushed.ok) return { ok: false, status: 500, error: `git push failed: ${scrubGitTail(pushed.stderr)}` };

  const pipelineIdForPr = state?.id || id;   // prefer the canonical state id
  // A run from the Azure Boards source links its work item to the PR.
  const sourceRef = provider.forge === 'azure' ? findPipelineRowById(pipelineIdForPr)?.source_ref ?? null : null;
  let workItemId = provider.forge === 'azure' ? workItemIdFromSourceRef(sourceRef, baseR) : null;
  // Why: Only the source repository's pull request links it: Azure can close the item at the first merge.
  if (workItemId && memberKey && !automationSourceIsRepo(sourceRef, baseR)) workItemId = null;
  // The run's GitHub issue, closed on merge: after the description.
  // Why: The branch is pushed by now: an extra that cannot be read must not fail the pull request.
  const closing = runSourceIssue(pipelineIdForPr, { baseRemote: baseR, memberKey })
    ? issueClosingLine({ sourceUrl: runSourceUrl(pipelineIdForPr), baseRepo: repo, body: description }) : '';
  let prompt = ''; try { prompt = provider.rest || closing ? '' : findPipelineRowById(pipelineIdForPr)?.prompt; } catch { /* no Refs */ }
  const issueLine = closing || promptIssueRefLine({ prompt, baseRepo: repo, body: description });   // no Closes: Refs for the issues the prompt names (GitHub only)
  // Spec D7: a shaped run's PR ends with its checklist (the latest review cycle that has one);
  // skipped when the description already carries it. Guarded like runSourceUrl: the branch is
  // already pushed, so a DB error must not become a failed PR.
  let cl = null;
  if (!description.includes(CHECKLIST_PR_MARKER)) {
    try { cl = latestChecklist(readPipelineExtras(pipelineIdForPr).reviews); } catch { cl = null; }
  }
  const checklistMd = cl ? checklistMarkdown(cl.checklist).trimEnd() : '';
  const lead = description || title || state.title || feature;
  const prBody = description || issueLine || checklistMd
    ? `${lead}${issueLine ? `\n\n${issueLine}` : ''}${checklistMd ? `\n\n${checklistMd}` : ''}` : '';
  const pr = await createPr({
    projectDir: repoDir, base, head: feature, title: title || state.title || feature, repo, headOwner,
    baseRemote: baseR, pushRemote: pushR, workItemId, draft,
    ...(prBody ? { body: prBody } : {}),
  });
  if (!pr.ok) {
    return { ok: false, status: pr.kind === 'unsupported' ? 422 : 500,
      error: `${provider.label} pull request failed: ${scrubGitText(pr.error)}`, ...(pr.kind ? { kind: pr.kind } : {}) };
  }
  // D6: draft only describes a PR this call created; an existing one is linked as-is.
  const newDraft = draft && !pr.existed;

  // Persist the PR facts we just learned, so History/stats survive a gh outage. A draft is 'OPEN' too (P18).
  if (pipelineIdForPr) {
    const facts = { url: pr.url, number: pr.number ?? prNumberFromUrl(pr.url), state: 'OPEN' };
    // A workspace member's PR is recorded per member; the row keeps the rollup (stats count the run once).
    if (memberKey) persistMemberPrState(pipelineIdForPr, memberKey, facts);
    else persistPrState(pipelineIdForPr, facts);
    // Who shipped it. No actor: worca opened it (a slice's draft).
    const where = memberKey ? ` in \`${target.memberName}\`` : '';
    appendAuditById(pipelineIdForPr, `PR ${pr.existed ? 'linked' : (newDraft ? 'created (draft)' : 'created')}${where}${byActor(actor)}: ${pr.url}`, { actor });
    if (!pr.existed) announcePrOpened(pipelineIdForPr, { prUrl: pr.url, draft: newDraft, memberName: memberKey ? target.memberName : null });
  }
  return { ok: true, pr, newDraft, remotes, pushRemote, baseRemote, repo, headOwner, baseR, pipelineIdForPr, closes: !!closing || !!workItemId };
}

/** Did a run's automation source (pipelines.source_ref, sources.mjs) come through this base remote's repository? A
 *  source with no recorded repository (the Azure Boards source) answers true: its linking is unchanged. */
function automationSourceIsRepo(sourceRef, baseR) {
  let ref = null;
  try { ref = typeof sourceRef === 'string' ? JSON.parse(sourceRef) : sourceRef; } catch { return true; }
  if (ref?.forge !== 'azure' || !ref.repo) return true;
  return String(ref.repo).toLowerCase() === String(baseR?.slug || '').toLowerCase();
}

const PR_TITLE_MAX = 256;   // the longest PR title POST /api/pr and the group ship flows take

/** Write each OPEN member PR's related-PRs block (POST /api/pr/crosslink, and a workspace automation's fix). */
async function crosslinkMemberPrs(pipelineId, state) {
  const known = readMemberPrStates(pipelineId);
  const linked = prStateMembers(state).filter((m) => known[m.memberKey]).map((m) => ({ ...m, pr: known[m.memberKey] }));
  const edited = [];
  const failed = [];
  if (linked.length >= 2) {
    for (const m of linked) {
      if (String(m.pr.state || '').toUpperCase() !== 'OPEN') continue;   // a merged PR's body is history
      const cur = await readPrBody({ projectDir: m.projectDir, prUrl: m.pr.url });
      if (!cur.ok) { failed.push({ memberKey: m.memberKey, error: cur.error }); continue; }
      const block = relatedPrsBlock({
        workspaceName: state.workspaceName || null,
        siblings: linked.filter((x) => x.memberKey !== m.memberKey).map((x) => ({ name: x.name, url: x.pr.url, state: x.pr.state })),
      });
      const next = withRelatedPrsBlock(cur.body, block);
      if (next === cur.body) continue;
      const r = await editPrBody({ projectDir: m.projectDir, prUrl: m.pr.url, body: next });
      if (r.ok) edited.push(m.memberKey); else failed.push({ memberKey: m.memberKey, error: r.error });
    }
  }
  return { edited, failed };
}

return {
  NO_PR_HOST, livePr, settleShipped, shipChainNow, sequencePrProbes, releasesPass, defaultPrRemotes, pickPrRemotes, forkPrRefusal, isPrStoreKey,
  prTargetFor, resolvePrPipeline, runSourceIssue, chainRootFor, stackedBaseFor, openMemberPr, createRunPr, PR_TITLE_MAX, crosslinkMemberPrs,
};
}
