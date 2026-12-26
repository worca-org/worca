// ui/server/automations.mjs — Git event automations: a run that starts when an issue or a pull request is opened.
// src/core/automations.mjs owns the decisions; everything here is reading and writing: the forge with Worca's own
// credential, runs through invokeStartRun, the Activity feed and the chats. The signed webhooks are in ui/server.mjs.
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { listRunArtifacts, resolveIndexedArtifactForRow } from '../../src/core/runs/artifact-index.mjs';
import { findPipelineRowById } from '../../src/core/runs/run-rows.mjs';
import { readPipelineStateById } from '../../src/core/runs/run-lookup.mjs';
import { readPipelineExtras, appendAuditById } from '../../src/core/runs/run-record.mjs';
import { getProjectByPath } from '../../src/core/projects.mjs';
import { modelForJob } from '../../src/core/model-roles.mjs';
import { auxTextCall } from '../../src/core/title.mjs';
import { mockEnabled } from '../../src/core/claude-runner.mjs';
import { budgetStatus, recordUtilityCost } from '../../src/core/cost-budget.mjs';
import { namingRuns, resolveNamingModel } from '../../src/core/naming.mjs';
import { asPersonMode, readGithubCredentials } from '../../src/core/github-credentials.mjs';
import { loadAppConfig, appBotLogin } from '../../src/core/github-app.mjs';
import { createOwnIdentityResolver } from '../../src/core/automation-identity.mjs';
import { createGithubIssuePictures, githubLabelOps, newestItems } from '../../src/core/automation-github.mjs';
import { listModels, modelCostConfig } from '../../src/core/config.mjs';
import { getDb } from '../../src/core/db.mjs';
import { fetchPullHead } from '../../src/core/git-sync.mjs';
import { listRemotes, anyPrHost, ghApi, branchExists, commitsAhead } from '../../src/core/git-info.mjs';
import { forgeOfPrUrl } from '../../src/core/forge.mjs';
import { setWatch } from '../../src/core/pr-watch.mjs';
import {
  createAutomationEngine, listRules as listAutomationRules, forgeOfRepo, TRIAGE_SYSTEM, triagePrompt, parseTriage, mockTriage, CONVERSATION_LIMITS,
} from '../../src/core/automations.mjs';
import { ensureAutomationTemplate, TEMPLATE_FOR_ACTION } from '../../src/core/automation-templates.mjs';
import { createAzureAutomationHost } from '../../src/core/automation-azure.mjs';
import { workspaceMembers as prStateMembers, openWorkspaceRunPrs, createPrWithDraftRetry } from '../../src/core/workspace-prs.mjs';
import { readWorkspace } from '../../src/core/workspaces.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { chainBaseBranchesOf } from '../../src/core/scheduler.mjs';
import { addNotification } from '../../src/core/notifications.mjs';

export function createServerAutomations(ctx) {
// Worca's own identities on a GitHub repository (src/core/automation-identity.mjs): each role's token login, or the App's
// `<slug>[bot]`; cached per repository, an hour when complete, five minutes when a lookup failed.
// Only Worca's OWN credentials are asked (asPerson: false); with "push as me" on the set is never complete. The cache key
// carries a fingerprint of the credentials, so a changed token or App resolves again.
const automationOwnIdentity = createOwnIdentityResolver({
  source: () => {
    const c = readGithubCredentials(process.env);
    const id = createHash('sha256').update([c.mode, c.read || '', c.write || '', process.env.WORCA_GH_APP_ID || '',
      process.env.WORCA_GH_APP_INSTALLATION_ID || ''].join('|')).digest('hex').slice(0, 16);
    return { mode: c.mode, asPerson: !!asPersonMode(process.env), id };
  },
  userLogin: async (role, repo) => { const r = await ghApi({ role, repo, path: 'user', asPerson: false }); return r.ok ? r.json?.login || null : null; },
  appLogin: async () => { const cfg = loadAppConfig(process.env); return cfg ? appBotLogin(cfg) : null; },
});
/** The project's remote whose repository is `repo` (the remote a PR head is fetched from), else origin. */
async function automationRemote(projectDir, repo) {
  const rl = await listRemotes(projectDir);
  const hit = rl.ok ? rl.remotes.find((r) => r.forge && String(r.slug || '').toLowerCase() === String(repo).toLowerCase()) : null;
  return hit?.name || 'origin';
}
/** A project's repository on GitHub (`owner/name`) or Azure DevOps (`dev.azure.com/org/project/repo`, its remote slug):
 *  origin's when it is on either, else the first such remote. */
async function projectAutomationRepo(projectDir) {
  const rl = await listRemotes(projectDir);
  if (!rl.ok) return null;
  const hosted = rl.remotes.filter((r) => (r.forge === 'github' || r.forge === 'azure') && r.slug);
  return (hosted.find((r) => r.name === 'origin') || hosted[0])?.slug || null;
}
// A workspace's members as the engine reads them (createAutomationEngine's workspaceMembers): each member's directory,
// key and repository, in the canonical member order (by project key). Cached a minute: the poll asks every tick.
const automationWsCache = new Map();
async function automationWorkspaceMembers(id, { fresh = false } = {}) {
  const hit = automationWsCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.value;
  const ws = await readWorkspace(id);
  const value = ws ? {
    name: ws.name || null,
    members: (await Promise.all(ws.projectPaths.map(async (dir) => ({
      name: getProjectByPath(dir)?.name || path.basename(dir), projectDir: dir, projectKey: projectKey(dir),
      repo: await projectAutomationRepo(dir).catch(() => null),
    })))).sort((a, b) => (a.projectKey < b.projectKey ? -1 : a.projectKey > b.projectKey ? 1 : 0)),
  } : null;
  automationWsCache.set(id, { at: Date.now(), value });
  return value;
}
/** Every Azure DevOps repository a rule watches: project rules' own, and workspace rules' members' (the service hook's
 *  work items are offered to each; the engine claims a workspace's once per Azure project). */
async function automationAzureRepos() {
  const out = new Set(listAutomationRules({ enabledOnly: true, scope: 'project' }).map((r) => r.repo).filter((r) => forgeOfRepo(r) === 'azure'));
  for (const id of new Set(listAutomationRules({ enabledOnly: true, scope: 'workspace' }).map((r) => r.workspaceId))) {
    for (const m of (await automationWorkspaceMembers(id))?.members || []) if (m.repo && forgeOfRepo(m.repo) === 'azure') out.add(m.repo);
  }
  return [...out];
}
async function automationPlanText(pipelineId) {
  const row = findPipelineRowById(pipelineId);
  if (!row) return null;
  // Why: Listed oldest first: the first plan is the unrefined one, and people would approve that.
  const plans = (await listRunArtifacts(row.id)).filter((a) => a.kind === 'plan' || /^plans\//.test(a.relPath));
  if (!plans.length) return null;
  const hit = await resolveIndexedArtifactForRow(row, plans[plans.length - 1].relPath);
  return hit ? hit.text : null;
}
/** Open a run's PR (createRunPr: the issue source adds `Closes #N`) and turn on Watch PR for it. The defaults are the Git automation's
 *  draft; the PR-when-done step passes `draft`, the starter as `actor` and `onDraftFallback`. A workspace run opens one per changed member. */
async function automationDraftPr(pipelineId, { draft = true, actor = 'automation', onDraftFallback = null } = {}) {
  if (!(await anyPrHost())) return { ok: false, error: 'no pull request host is available (install the GitHub CLI)' };
  const state = readPipelineStateById(pipelineId);
  if (!state) return { ok: false, error: 'the run is gone' };
  if (state.target === 'workspace') return automationWorkspacePrs(pipelineId, state, { draft, actor, onDraftFallback });
  const target = ctx.prTargetFor(state);
  if (target.error || !target.repoDir) return { ok: false, error: target.error || 'the run has no project' };
  const walked = chainBaseBranchesOf(pipelineId);
  const chain = (walked.length ? walked : (target.source ? [target.source] : [])).filter((b) => b !== target.feature);
  const base = chain[0] || null;
  if (!base) return { ok: false, error: 'the run has no base branch' };
  const out = await createPrWithDraftRetry(ctx.createRunPr, { id: pipelineId, state, target, base, draft, actor }, onDraftFallback);
  if (!out.ok) return { ok: false, error: out.error };
  // Why: Watch pushes fixes by itself: never turn it on for a pull request that a person opened before.
  if (!out.pr.existed && forgeOfPrUrl(out.pr.url)) {   // a PR a person already opened keeps its own Watch state
    try {
      setWatch({ prUrl: out.pr.url, pipelineId: out.pipelineIdForPr, memberKey: '', pushRemote: out.pushRemote, enabled: true, enabledBy: actor });
      ctx.broadcast(ctx.prWatchFrame(out.pipelineIdForPr, null));
      ctx.kickPrWatch();
    } catch (err) { console.error(`[worca-ui] ${actor}: could not watch ${out.pr.url}: ${err?.message || err}`); }
  }
  return { ok: true, url: out.pr.url, fellBack: !!out.fellBack, existed: !!out.pr.existed, newDraft: !!out.newDraft };
}
/** A workspace run's PRs, one per changed member (src/core/workspace-prs.mjs openWorkspaceRunPrs). */
const automationWorkspacePrs = (id, state, opts) => openWorkspaceRunPrs(id, state, opts, { prStateMembers, branchExists, commitsAhead, prTargetFor: ctx.prTargetFor, createRunPr: ctx.createRunPr, forgeOfPrUrl, setWatch, broadcast: ctx.broadcast, prWatchFrame: ctx.prWatchFrame, kickPrWatch: ctx.kickPrWatch, crosslinkMemberPrs: ctx.crosslinkMemberPrs, readPipelineStateById, appendAuditById });
const automationHost = {
  listIssues: async ({ repo, since, etag }) => {
    const q = new URLSearchParams({ state: 'open', sort: 'updated', direction: 'asc', since, per_page: '50' });
    const r = await ghApi({ repo, path: `repos/${repo}/issues?${q}`, etag });
    return r.ok ? { ok: true, notModified: !!r.notModified, items: Array.isArray(r.json) ? r.json : [], etag: r.etag } : r;
  },
  getPr: async ({ repo, number }) => { const r = await ghApi({ repo, path: `repos/${repo}/pulls/${Number(number)}` }); return r.ok ? { ok: true, pr: r.json } : r; },
  getIssue: async ({ repo, number }) => { const r = await ghApi({ repo, path: `repos/${repo}/issues/${Number(number)}` }); return r.ok ? { ok: true, issue: r.json } : r; },
  listComments: async ({ repo, since }) => {
    const q = new URLSearchParams({ sort: 'updated', direction: 'asc', since, per_page: '100' });
    const r = await ghApi({ repo, path: `repos/${repo}/issues/comments?${q}` });
    return r.ok ? { ok: true, items: Array.isArray(r.json) ? r.json : [] } : r;
  },
  // One issue's newest comments (the last page when there are several), for a rule that re-runs on comments.
  issueComments: ({ repo, number }) => newestItems(ghApi, { repo, path: `repos/${repo}/issues/${Number(number)}/comments`, want: CONVERSATION_LIMITS.comments }),
  comment: ({ repo, number, body }) => ghApi({ role: 'write', repo, method: 'POST', path: `repos/${repo}/issues/${Number(number)}/comments`, body: { body } }),
  // One review, event COMMENT: Worca never approves or requests changes.
  review: ({ repo, number, commitId, review }) => ghApi({ role: 'write', repo, method: 'POST', path: `repos/${repo}/pulls/${Number(number)}/reviews`,
    body: { ...(commitId ? { commit_id: commitId } : {}), event: 'COMMENT', body: review.body, comments: review.comments } }),
  prFiles: async ({ repo, number }) => {
    const r = await ghApi({ repo, path: `repos/${repo}/pulls/${Number(number)}/files?per_page=100` });
    return r.ok ? { ok: true, files: (Array.isArray(r.json) ? r.json : []).map((f) => f.filename) } : r;
  },
  fetchPrHead: async ({ projectDir, repo, number, headSha }) => {
    const remote = await automationRemote(projectDir, repo);
    const r = await fetchPullHead(projectDir, { remote, number });
    if (!r.ok) return r;
    if (headSha && r.sha && r.sha !== headSha) return { ok: false, error: 'the pull request moved while Worca fetched it' };
    return { ok: true, ref: r.ref, remote };
  },
  ownLogins: (repo) => automationOwnIdentity(repo),
  addLabels: ({ repo, number, labels }) => ghApi({ role: 'write', repo, method: 'POST', path: `repos/${repo}/issues/${Number(number)}/labels`, body: { labels } }),
  ...githubLabelOps(ghApi),
  // Why: GitHub lists label events oldest first, so the newest are on the last page.
  labeledAt: async ({ repo, number, label }) => {
    const path = `repos/${repo}/issues/${Number(number)}/events?per_page=100`;
    let r = await ghApi({ repo, path });
    if (!r.ok) return r;
    let items = Array.isArray(r.json) ? r.json : [];
    const last = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(String(r.link || ''))?.[1];
    if (last && Number(last) > 1) {
      r = await ghApi({ repo, path: `${path}&page=${Number(last)}` });
      if (!r.ok) return r;
      items = [...items, ...(Array.isArray(r.json) ? r.json : [])];
    }
    const want = String(label || '').toLowerCase();
    const at = items.filter((e) => e?.event === 'labeled' && String(e.label?.name || '').toLowerCase() === want)
      .map((e) => e.created_at).filter(Boolean).sort().pop() || null;
    return { ok: true, at };
  },
};
const automationIssuePictures = createGithubIssuePictures({ ghApi, fetch });   // an issue's pictures, under the outbound policy
/** Triage's one cheap model call (the Smart run naming model: the Models page's Run naming pick, else the cheapest
 *  ready Claude model at its lowest effort). Recorded as utility spend `triage`: never billed to a run. Null when the
 *  total budget is spent or the model gives no usable answer; the engine then proposes a root-cause plan as before. */
async function automationClassify(ev) {
  if (mockEnabled({})) return mockTriage(ev);
  if (budgetStatus().blocked) return null;
  const pick = resolveNamingModel(await modelForJob('automationTriage'), await listModels(''), modelCostConfig);
  if (!namingRuns(pick)) return null;   // a refusal (nothing set, Claude Code signed out): the engine proposes a root-cause plan
  const out = await auxTextCall({ systemPrompt: TRIAGE_SYSTEM, prompt: triagePrompt(ev), model: pick.model || undefined },
    { effortOverride: pick.effort || undefined, onCost: (c) => { try { recordUtilityCost('triage', c); } catch { /* the ledger never fails triage */ } } });
  return parseTriage(out);
}
// Azure DevOps (automation-azure.mjs): the same contract in GitHub's shapes; a PR head is its source branch.
const automationAzureHost = createAzureAutomationHost({
  fetchHead: async ({ projectDir, repo, number, branch }) => {
    const remote = await automationRemote(projectDir, repo);
    const r = await fetchPullHead(projectDir, { remote, number, branch });
    return r.ok ? { ok: true, ref: r.ref, sha: r.sha, remote } : r;
  },
});
const automationHostFor = (repo) => (forgeOfRepo(repo) === 'azure' ? automationAzureHost : automationHost);
function automationNotify({ kind, event, rule, message }) {
  const quiet = kind === 'started' || kind === 'done' || kind === 'queued' || (kind === 'skipped' && event?.reason !== 'daily-cap');
  addNotification({ kind: `automation_${kind}`, severity: quiet ? 'info' : 'problem', pipelineId: event?.pipelineId || null,
    projectDir: rule?.projectDir || null, title: event ? `${event.repo}#${event.number}` : 'Automation', message });
  ctx.emitChanged('notifications-changed');
}
const automations = createAutomationEngine({
  hostFor: automationHostFor,
  ownLogins: (repo) => automationHostFor(repo).ownLogins(repo),
  isOwnPr: (url) => !!getDb().prepare('SELECT 1 FROM pipelines WHERE pr_url = ? UNION SELECT 1 FROM pipeline_member_prs WHERE pr_url = ? LIMIT 1').get(url, url),
  // A feature request's proposal is a plan for the change, a bug's a reproduction and root cause.
  // A fix after an approved plan goes straight to Implement ⇄ Review.
  ensureTemplate: (action, { triage = null, approved = false } = {}) => ensureAutomationTemplate(
    action === 'propose' && triage === 'feature' ? 'planOnly' : action === 'fix' && approved ? 'approvedFix' : TEMPLATE_FOR_ACTION[action] || 'fix'),
  classify: automationClassify,
  startRun: async (body, { startedBy, trigger, extrasFiles = null }) => {
    const out = await ctx.invokeStartRun(body, null, { startedBy, automation: true, extrasFiles });
    if (out.status === 200 && out.body?.runId) {
      const entry = ctx.runs.get(out.body.runId);
      if (entry) entry.automationTrigger = trigger;
    }
    return out;
  },
  pipelineOfRun: (runId) => {
    const entry = ctx.runs.get(runId);
    if (!entry?.pipelineId) return null;
    if (entry.automationTrigger && !entry.automationAudited) {
      entry.automationAudited = true;
      try { appendAuditById(entry.pipelineId, `Started by a Git event automation: ${entry.automationTrigger}.`, { actor: 'automation' }); } catch { /* best effort */ }
    }
    return entry.pipelineId;
  },
  // Why: A run says `done` before its work is committed: a pull request opened then would miss that work.
  pipelineStatus: (id) => {
    const e = ctx.liveRunEntry(id);
    if ((e && !e.settled) || ctx.isFinishingRun(id)) return e && !ctx.SETTLED_RUN.has(String(e.status || '')) ? String(e.status || 'running') : 'running';
    return findPipelineRowById(id)?.status || null;
  },
  pipelineCost: (id) => Number(findPipelineRowById(id)?.total_cost_usd) || 0,
  stopRun: async (pipelineId) => {
    const e = ctx.liveRunEntry(pipelineId);
    const runId = e ? [...ctx.runs.entries()].find(([, v]) => v === e)?.[0] : null;
    if (runId) await ctx.stopRun(runId, 'automation');
  },
  planText: automationPlanText,
  issuePictures: (a) => (/^dev\.azure\.com\//i.test(String(a.repo || '')) ? null : automationIssuePictures(a)),   // GitHub only
  reviews: (pipelineId) => readPipelineExtras(pipelineId).reviews.filter((r) => r.kind === 'impl' || r.kind === 'impl-review' || !r.kind),
  openDraftPr: (pipelineId) => automationDraftPr(pipelineId),
  workspaceMembers: (id) => automationWorkspaceMembers(id),
  runUrl: () => null,
  notify: automationNotify,
  onChange: () => ctx.broadcast({ type: 'automations-changed' }),
  // Runs are followed every minute (the cost cap); with webhooks the hosts are polled only as a 5-minute catch-up.
  intervalMs: 60_000,
  pollEveryMs: () => (ctx.webhookSecret() || ctx.adoWebhookSecret() ? 300_000 : 60_000),
  log: (m) => console.warn(`[worca-ui] ${m}`),
});
const kickAutomations = () => { void automations.runner.kick(); };

return { projectAutomationRepo, automationWorkspaceMembers, automationAzureRepos, automationDraftPr, automationHost, automations, kickAutomations };
}
