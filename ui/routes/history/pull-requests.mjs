import { JobModelRefusal } from '../../../src/core/model-roles.mjs';
import { appendAuditById, readMemberPrStates, readPrState } from '../../../src/core/runs/run-record.mjs';
import { readPipeline, readPipelineByKey } from '../../../src/core/runs/run-lookup.mjs';
import { isSyntacticRef } from '../../../src/core/ask/proposal.mjs';
import { prCardLinkRefusal, prCardResult } from '../../../src/core/ask/receipt.mjs';
import { ASK_ID_RE, findCard as askFindCard, getThread as askGetThread } from '../../../src/core/ask/store.mjs';
import { failedBecauseSignedOut } from '../../../src/core/claude-auth.mjs';
import { readPrRemotePrefs, setPrRemotePrefs } from '../../../src/core/config.mjs';
import { recordRunRelease, releaseVersionHint } from '../../../src/core/draft-release.mjs';
import { FORGE_LABEL, forgeOfPrUrl, REST_PR_FORGES } from '../../../src/core/forge.mjs';
import { anyPrHost, hasGh, listRemoteBranches, listRemotes, prBaseBranch, prChecks, prMergeable, prProviderFor } from '../../../src/core/git-info.mjs';
import { INTERACTIVE_TTL_MS, commitsBetween, fetchRemote, isSafeBranchName, isSafeRemoteName, scrubGitText } from '../../../src/core/git-sync.mjs';
import { actorOf, byActor } from '../../../src/core/identity.mjs';
import { helperEngineFor } from '../../../src/core/model-env.mjs';
import { PR_BODY_MAX, generatePrDescription, readPrTargetDiff } from '../../../src/core/pr-description.mjs';
import { getWatch, setWatch } from '../../../src/core/pr-watch.mjs';
import { limitBlocked, readLimitKeyOfPrUrl } from '../../../src/core/host-rate-limit.mjs';
import { CLAUDE_SIGNED_OUT_CODE, CLAUDE_SIGNED_OUT_MESSAGE } from '../../../src/core/preflight.mjs';
import { chainBaseBranchesOf, stackedPrBaseOf } from '../../../src/core/scheduler.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { parseReleaseChoice } from '../../../src/shared/release-version.mjs';
import { baseNotFetchedText } from '../../../src/shared/run-model.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, optBool, sendMapped } from '../http.mjs';

export function register(app, ctx) {
app.get('/api/pr/remotes', async (req, res) => {
  const resolved = await ctx.resolvePrPipeline(req.query || {}, res);
  if (!resolved) return;
  const target = ctx.prTargetFor(resolved.state, req.query && req.query.memberKey);
  if (target.error) return badRequest(res, target.error);
  const repoDir = target.repoDir;
  if (!repoDir) return badRequest(res, 'pipeline has no project directory');
  const { feature, source } = target;
  const rl = await listRemotes(repoDir);
  const remoteNames = rl.remotes.map((r) => r.name);
  const walked = chainBaseBranchesOf(resolved.state.id || resolved.id);
  const chain = (await Promise.all((walked.length ? walked : (source ? [source] : []))
    .map((b) => prBaseBranch(repoDir, b, remoteNames)))).filter((b) => b !== feature);
  const pipelineId = resolved.state.id || resolved.id;
  let stacked = null;
  try {
    stacked = stackedPrBaseOf(pipelineId, chain);
    if (stacked) stacked = await prBaseBranch(repoDir, stacked, remoteNames);
  } catch (err) { stacked = null; console.error(`[worca-ui] stacked PR base: ${err?.message || err}`); }
  const defaultBase = stacked || chain[0] || null;
  if (!rl.ok) {
    const issue = ctx.runSourceIssue(pipelineId, { memberKey: target.memberKey });
    return res.status(500).json({ error: `git remote failed: ${scrubGitText(rl.error)}`, chain, defaultBase, issue });
  }
  const remembered = readPrRemotePrefs(repoDir);
  const defaults = ctx.defaultPrRemotes(rl.remotes, remembered);
  const baseRemote = defaults.baseRemote;
  const issue = ctx.runSourceIssue(pipelineId, { baseRemote: rl.remotes.find((r) => r.name === baseRemote) || null, memberKey: target.memberKey });
  const runBranch = resolved.state.branch || {};
  const sameRef = runBranch.sync?.remote === baseRemote
    && await prBaseBranch(repoDir, runBranch.source, remoteNames) === defaultBase;
  const baseSha = (sameRef && runBranch.sync?.remoteSha) || runBranch.baseSha || null;
  const bf = isSafeRemoteName(baseRemote) ? await fetchRemote(repoDir, { remote: baseRemote, maxAgeMs: INTERACTIVE_TTL_MS }) : null;
  const rb = await listRemoteBranches(repoDir, rl.remotes.map((r) => r.name));
  const branches = {};
  for (const [name, list] of Object.entries(rb.byRemote)) branches[name] = list.filter((b) => b !== feature);
  const movedSinceRun = baseSha && isSafeRemoteName(baseRemote) && isSafeBranchName(defaultBase)
    ? await commitsBetween(repoDir, baseSha, `refs/remotes/${baseRemote}/${defaultBase}`) : null;
  const bfNoRemote = !!(bf && !bf.ok && (bf.kind === 'no-remote' || bf.kind === 'bad-remote'));
  const baseStatus = { base: defaultBase, remote: baseRemote, movedSinceRun,
    fetchedAt: bf ? bf.fetchedAt || null : null, stale: !!(bf && !bf.ok && !bfNoRemote) };
  const remotes = await Promise.all(rl.remotes.map(async ({ fetchUrl, pushUrl, ...r }) => {
    const p = prProviderFor(r);
    const a = await p.available();
    return { ...r, prHost: r.forge ? p.label : null, prSupported: a.ok, ...(a.ok ? {} : { prReason: a.reason }) };
  }));
  res.json({ ok: true, remotes, defaults, remembered,
    chain, defaultBase, branches, baseStatus, issue, release: await releaseVersionHint(repoDir) });
});
app.post('/api/pr', async (req, res) => {
  const body = req.body || {};
  if (!(typeof body.id === 'string' && body.id.trim())) return badRequest(res, 'id is required');
  await createPrRoute(req, res, body);
});
async function createPrRoute(req, res, body) {
  let description = '';
  if (body.body !== undefined && body.body !== null) {
    if (typeof body.body !== 'string') return badRequest(res, 'body must be a string');
    if (body.body.length > PR_BODY_MAX) return badRequest(res, `body must be at most ${PR_BODY_MAX} characters`);
    description = body.body.trim() ? body.body.trimEnd() : '';
  }
  let title = null;
  if (body.title !== undefined && body.title !== null) {
    if (typeof body.title !== 'string') return badRequest(res, 'title must be a string');
    if (body.title.length > ctx.PR_TITLE_MAX) return badRequest(res, `title must be at most ${ctx.PR_TITLE_MAX} characters`);
    title = body.title.trim() || null;
  }
  const wrong = optBool(body, 'draft') || optBool(body, 'watch');
  if (wrong) return badRequest(res, wrong);
  const draft = body.draft === true;
  const relChoice = parseReleaseChoice(body.release);
  if (relChoice.error) return badRequest(res, relChoice.error);
  const hasAskThread = body.askThreadId !== undefined && body.askThreadId !== null;
  const hasAskCard = body.askCardId !== undefined && body.askCardId !== null;
  let askPrLink = null;
  if (hasAskThread || hasAskCard) {
    if (!hasAskThread || !hasAskCard) return badRequest(res, 'askThreadId and askCardId must be provided together');
    if (typeof body.askThreadId !== 'string' || !ASK_ID_RE.test(body.askThreadId)
      || typeof body.askCardId !== 'string' || !ASK_ID_RE.test(body.askCardId)) return badRequest(res, 'invalid askThreadId or askCardId');
    const askThread = askGetThread(body.askThreadId);
    // Why: Without this check a person links their pull request to a card in another person's chat.
    if (!askThread || !ctx.askThreadVisible(askThread, req)) return badRequest(res, 'unknown askThreadId');
    askPrLink = { threadId: body.askThreadId, cardId: body.askCardId };
  }
  if (!(await anyPrHost())) {
    return res.status(409).json({ error: ctx.NO_PR_HOST });
  }
  const resolved = await ctx.resolvePrPipeline(body, res);
  if (!resolved) return;
  const { id, state } = resolved;
  const sameBr = (body.memberKey && state.branches && state.branches[body.memberKey]) || state.branch;
  if (sameBr && sameBr.sameAsSource === true && sameBr.mergeBack?.merged !== false) {
    return res.status(409).json({ error: sameBr.mergeBack?.merged === true
      ? 'this run\'s work is already on its source branch. Push the source instead of creating a PR'
      : 'this run is still merging its work back into the source branch. Try again in a moment' });
  }

  const target = ctx.prTargetFor(state, body.memberKey);
  if (target.error) return badRequest(res, target.error);
  const { repoDir, feature, source, memberKey } = target;
  if (relChoice.value && (memberKey || body.memberKey)) return badRequest(res, 'a release is for a single-project run');
  if (askPrLink) {
    const found = askFindCard(askPrLink.threadId, askPrLink.cardId);
    const refusal = found ? prCardLinkRefusal(found.block, { id, memberKey: memberKey || null }) : { status: 400, error: 'unknown askCardId' };
    if (refusal) return res.status(refusal.status).json({ error: refusal.error });
  }
  if (!repoDir || !feature || !source) {
    return badRequest(res, 'pipeline has no branch info to create a PR');
  }
  let base = source;
  if (body.baseBranch !== undefined && body.baseBranch !== null) {
    const b = typeof body.baseBranch === 'string' ? body.baseBranch.trim() : '';
    if (!isSyntacticRef(b)) return badRequest(res, `invalid base branch: ${String(body.baseBranch).slice(0, 80)}`);
    if (b === feature) return badRequest(res, 'the base branch cannot be the feature branch');
    base = b;
  } else if (!memberKey && Array.isArray(state.branch?.tookIn) && state.branch.tookIn.length) {
    const walked = chainBaseBranchesOf(state.id || id);
    const derived = stackedPrBaseOf(state.id || id, walked.length ? walked : [source]);
    base = derived && isSyntacticRef(derived) && derived !== feature ? derived : source;
  }

  const out = await ctx.createRunPr({ id, state, target, base, memberKey, title,
    remotes: { pushRemote: body.pushRemote, baseRemote: body.baseRemote }, description, draft, actor: actorOf(req) });
  if (!out.ok) {
    return res.status(out.status).json({ error: out.error, ...(out.kind ? { kind: out.kind } : {}), ...(out.forge ? { forge: out.forge } : {}) });
  }
  const { pr, newDraft, remotes, pushRemote, baseRemote, repo, headOwner, baseR, pipelineIdForPr } = out;
  if (relChoice.value) {
    try { recordRunRelease(id, { version: relChoice.value.version, target: base }); }
    catch (err) { console.error(`[worca-ui] could not record the release: ${err?.message || err}`); }
  }
  if (remotes.length) {
    try { await setPrRemotePrefs(repoDir, { pushRemote, baseRemote }); } catch {}
  }

  if (askPrLink) {
    // Why: Read again: another member's PR can have joined this card while this one was being opened.
    const cur = askFindCard(askPrLink.threadId, askPrLink.cardId);
    if (cur) {
      try { ctx.flipCard(askPrLink.threadId, askPrLink.cardId, { state: 'applied', card: { result: prCardResult(cur.block, { url: pr.url, draft: newDraft, existed: !!pr.existed, memberKey }) } }); }
      catch (err) { console.error(`[worca-ui] pull-request card flip failed: ${err && err.message ? err.message : err}`); }
    }
  }
  const mergeable = await prMergeable({ projectDir: repoDir, head: feature, repo, headOwner, prUrl: pr.url || null, baseRemote: baseR });
  let watching;
  if (body.watch === true) {
    watching = false;
    if (forgeOfPrUrl(pr.url)) {
      try {
        const w = setWatch({ prUrl: pr.url, pipelineId: pipelineIdForPr, memberKey: memberKey || '', pushRemote, enabled: true, enabledBy: actorOf(req) });
        watching = !!w.enabled;
        ctx.broadcast(ctx.prWatchFrame(pipelineIdForPr, memberKey));
        ctx.kickPrWatch();
      } catch (err) { console.error(`[worca-ui] could not watch PR: ${err?.message || err}`); }
    }
  }
  res.json({ ok: true, url: pr.url, mergeable, existed: !!pr.existed, draft: newDraft,
    ...(memberKey ? { memberKey } : {}), ...(body.watch === true ? { watching } : {}) });
}

function watchView(w) {
  return { watching: !!w?.enabled, status: w?.status || null, reason: w?.reason || null, activePipelineId: w?.activePipelineId || null,
    resolving: !!w?.pending?.conflict && w.pending.conflict.why !== 'behind',
    mergingBase: w?.pending?.conflict?.why === 'behind' ? w.pending.conflict.base || null : null,
    fixRuns: Number(w?.fixRuns) || 0 };
}
async function prWatchTarget(src, res) {
  const resolved = await ctx.resolvePrPipeline(src, res); if (!resolved) return null;
  const { state, id } = resolved;
  if (state.archivedAt || state.archived_at) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  const target = ctx.prTargetFor(state, src.memberKey); if (target.error) { badRequest(res, target.error); return null; }
  const pr = target.memberKey
    ? readMemberPrStates(state.id || id)[target.memberKey]
    : readPrState(state.id || id);
  const forge = forgeOfPrUrl(pr?.url);
  if (!pr?.url || pr.state !== 'OPEN' || !forge) { badRequest(res, 'an open GitHub, Azure DevOps or Bitbucket pull request is required'); return null; }
  return { state, id: state.id || id, target, pr, forge };
}
app.get('/api/pr/watch', async (req, res) => {
  const t = await prWatchTarget(req.query, res); if (t) res.json(watchView(getWatch(t.pr.url)));
});
app.get('/api/pr/checks', async (req, res) => {
  const t = await prWatchTarget(req.query, res); if (!t) return;
  const read = await prChecks({ projectDir: t.target.repoDir, prUrl: t.pr.url });
  const held = read ? null : limitBlocked(readLimitKeyOfPrUrl(t.pr.url) || {});
  res.json({ ...(read || { checks: null, mergeable: 'UNKNOWN' }), ...(held ? { rateLimitedUntil: new Date(held.until).toISOString() } : {}),
    watch: watchView(getWatch(t.pr.url)) });
});
app.post('/api/pr/watch', async (req, res) => {
  const body = req.body || {}; if (typeof body.watch !== 'boolean') return badRequest(res, 'watch must be a boolean');
  const t = await prWatchTarget(body, res); if (!t) return;
  // Why: Without the watch's own remote, a PR pushed to a fork is looked for on origin and never fixed.
  const published = t.target.memberKey ? t.state.branches?.[t.target.memberKey]?.published : t.state.branch?.published;
  const pushRemote = getWatch(t.pr.url)?.pushRemote || published?.remote || 'origin';
  const w = setWatch({ prUrl: t.pr.url, pipelineId: t.id, memberKey: t.target.memberKey || '', pushRemote, enabled: body.watch,
    enabledBy: actorOf(req) });
  ctx.broadcast(ctx.prWatchFrame(t.id, t.target.memberKey));
  if (w.enabled) ctx.kickPrWatch();
  res.json(watchView(w));
});
const resolveRefusals = (host) => ({
  BUSY: [409, 'A fix run is already working on this pull request.'],
  RATE_LIMITED: [429, `${host} is rate limiting Worca; try again in a minute.`],
  ORIGIN_GONE: [409, 'The run that created this PR, or its branch, is gone.'],
  READ_FAILED: [502, `Could not read the pull request from ${host}.`],
  PR_CLOSED: [409, 'The pull request is no longer open.'],
  NO_CONFLICT: [409, `${host} reports no merge conflicts on this pull request now.`],
  NEEDS_PERSON: [409, 'The branch cannot be fixed unattended right now.'],
  NOT_STARTED: [409, 'The fix run could not start now (the branch is busy, or git did not answer). Try again.'],
});
app.post('/api/pr/resolve', async (req, res) => {
  const body = req.body || {};
  const t = await prWatchTarget(body, res); if (!t) return;
  const published = t.target.memberKey ? t.state.branches?.[t.target.memberKey]?.published : t.state.branch?.published;
  const cur = getWatch(t.pr.url);
  // Why: Only when there is no watch yet: this call would switch an existing one off.
  const w = cur || setWatch({ prUrl: t.pr.url, pipelineId: t.id, memberKey: t.target.memberKey || '',
    pushRemote: published?.remote || 'origin', enabled: false, enabledBy: actorOf(req) });
  const r = await ctx.prWatcher.resolveOnce(w);
  ctx.broadcast(ctx.prWatchFrame(t.id, t.target.memberKey));
  if (r.ok) return res.json(watchView(r.watch));
  const [status, error] = resolveRefusals(FORGE_LABEL[forgeOfPrUrl(t.pr.url)] || 'GitHub')[r.code] || [500, 'Could not start the conflict fix.'];
  const why = r.code === 'NEEDS_PERSON' ? r.watch?.reason : null;
  res.status(status).json({ error: why ? `${error} (${baseNotFetchedText(why) || why})` : error, code: r.code, watch: watchView(r.watch) });
});

async function describeTarget(state, id, namedRemote, forge) {
  const named = typeof namedRemote === 'string' ? namedRemote.trim() : namedRemote;
  const target = state.target === 'workspace' ? null : ctx.prTargetFor(state);
  if (!target?.repoDir) return { baseRemote: undefined, issueRef: null };
  const rl = await listRemotes(target.repoDir).catch(() => null);
  if (!rl?.ok) return { baseRemote: undefined, issueRef: null };
  const name = rl.remotes.some((r) => r.name === named) ? named : ctx.defaultPrRemotes(rl.remotes, readPrRemotePrefs(target.repoDir)).baseRemote;
  const remote = rl.remotes.find((r) => r.name === name) || null;
  const issue = forge === 'github' ? ctx.runSourceIssue(state.id || id, { baseRemote: remote }) : null;
  const inBase = issue && String(remote?.slug || '').toLowerCase() === issue.slug.toLowerCase();
  return { baseRemote: name || undefined, issueRef: issue ? (inBase ? `#${issue.number}` : `${issue.slug}#${issue.number}`) : null };
}

async function prTargetDiffOf(state, baseBranch, namedRemote, resolvedRemote) {
  try {
    const target = ctx.prTargetFor(state);
    if (target.error || !target.repoDir || !target.feature) return null;
    let baseRemote = resolvedRemote;
    if (!baseRemote) {
      const rl = await listRemotes(target.repoDir);
      const remotes = rl.ok ? rl.remotes : [];
      const named = typeof namedRemote === 'string' ? namedRemote.trim() : '';
      baseRemote = remotes.some((r) => r.name === named) ? named
        : ctx.defaultPrRemotes(remotes, readPrRemotePrefs(target.repoDir)).baseRemote;
    }
    if (isSafeRemoteName(baseRemote)) await fetchRemote(target.repoDir, { remote: baseRemote, maxAgeMs: INTERACTIVE_TTL_MS });
    return await readPrTargetDiff({ repoDir: target.repoDir, feature: target.feature, baseBranch, baseRemote });
  } catch { return null; }
}
app.post('/api/pr/describe', async (req, res) => {
  const body = req.body || {};
  let baseBranch;
  if (body.baseBranch !== undefined && body.baseBranch !== null) {
    baseBranch = typeof body.baseBranch === 'string' ? body.baseBranch.trim() : '';
    if (!isSyntacticRef(baseBranch)) return badRequest(res, `invalid base branch: ${String(body.baseBranch).slice(0, 80)}`);
  }
  if (body.baseRemote !== undefined && body.baseRemote !== null && typeof body.baseRemote !== 'string') {
    return badRequest(res, 'baseRemote must be a string');
  }
  const resolved = await ctx.resolvePrPipeline(body, res);
  if (!resolved) return;
  const { id, state } = resolved;
  const key = typeof body.projectKey === 'string' && body.projectKey.trim()
    ? body.projectKey : projectKey(ctx.resolveProjectDir(body.projectDir));
  const life = new AbortController();
  res.on('close', () => { if (!res.writableEnded) life.abort(); });
  try {
    const forge = REST_PR_FORGES.has(body.forge) ? body.forge : 'github';
    const { baseRemote, issueRef } = await describeTarget(state, id, body.baseRemote, forge).catch(() => ({ issueRef: null }));
    const diff = baseBranch ? await prTargetDiffOf(state, baseBranch, body.baseRemote, baseRemote) : null;
    const text = await generatePrDescription(key, state.id || id, { baseBranch, baseRemote, issueRef, signal: life.signal, forge, diff });
    res.json({ ok: true, body: text });
  } catch (err) {
    if (life.signal.aborted) return;
    if (err instanceof JobModelRefusal) return res.status(409).json({ code: err.code, error: err.message, role: err.role });
    const msg = errText(err);
    if (msg !== 'pipeline not found' && helperEngineFor(state.runEngine || 'claude') === 'claude' && await failedBecauseSignedOut({ message: msg })) {
      return res.status(409).json({ code: CLAUDE_SIGNED_OUT_CODE, error: CLAUDE_SIGNED_OUT_MESSAGE });
    }
    sendMapped(res, err, msg === 'pipeline not found' ? 404 : 500);
  }
});

app.post('/api/pr/mergeable', async (req, res) => {
  const body = req.body || {};
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return badRequest(res, 'id is required');
  if (!(await anyPrHost())) return res.json({ ok: true, mergeable: 'UNKNOWN' });

  try {
    let state = null;
    if (typeof body.projectKey === 'string' && body.projectKey.trim()) {
      const key = body.projectKey.trim();
      if (!ctx.isPrStoreKey(key)) return res.json({ ok: true, mergeable: 'UNKNOWN' });
      const data = await readPipelineByKey(key, id);
      state = data && data.state;
    } else {
      const projectDir = ctx.resolveProjectDir(body.projectDir);
      if (!projectDir) return badRequest(res, 'projectDir or projectKey is required');
      const data = await readPipeline(projectDir, id);
      state = data && data.state;
    }

    if (!state) return res.json({ ok: true, mergeable: 'UNKNOWN' });
    const target = ctx.prTargetFor(state, body.memberKey);
    if (target.error || !target.repoDir || !target.feature) return res.json({ ok: true, mergeable: 'UNKNOWN' });

    const pid = state.id || id;
    const prUrl = (target.memberKey ? readMemberPrStates(pid)[target.memberKey]?.url : readPrState(pid)?.url) || null;
    const mergeable = await prMergeable({ projectDir: target.repoDir, head: target.feature, prUrl });
    res.json({ ok: true, mergeable });
  } catch {
    res.json({ ok: true, mergeable: 'UNKNOWN' });
  }
});

app.post('/api/pr/crosslink', async (req, res) => {
  const body = req.body || {};
  if (!(typeof body.id === 'string' && body.id.trim())) return badRequest(res, 'id is required');
  if (!(await hasGh())) return res.status(409).json({ error: 'GitHub CLI (gh) is not available' });
  const resolved = await ctx.resolvePrPipeline(body, res);
  if (!resolved) return;
  const { id, state } = resolved;
  if (state.target !== 'workspace') return badRequest(res, 'cross-linking applies to workspace runs only');
  const pipelineId = state.id || id;
  const { edited, failed } = await ctx.crosslinkMemberPrs(pipelineId, state);
  if (edited.length) {
    const by = actorOf(req);
    appendAuditById(pipelineId, `Cross-linked ${edited.length} pull request${edited.length === 1 ? '' : 's'} to their siblings${byActor(by)}.`, { actor: by });
  }
  res.json({ ok: true, edited, failed });
});
}
