import { appendAuditById } from '../../../src/core/runs/run-record.mjs';
import { updateBranchRecords } from '../../../src/core/checkout.mjs';
import { setPrRemotePrefs } from '../../../src/core/config.mjs';
import { branchPushedTo, branchTips, pushBranch, tipsRelation } from '../../../src/core/git-info.mjs';
import { actorOf, byActor } from '../../../src/core/identity.mjs';
import { liveFeature, workspaceMembers as prStateMembers } from '../../../src/core/workspace-prs.mjs';
import { badRequest } from '../http.mjs';
import { scrubGitTail } from '../../../src/core/git-sync.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';

export function register(app, ctx) {
function publishMembers(state) {
  if (state.target !== 'workspace') {
    return [{ memberKey: null, name: null, repoDir: state.projectDir || null,
      feature: liveFeature(state.branch), published: state.branch?.published || null }];
  }
  return prStateMembers(state).map((m) => ({ memberKey: m.memberKey, name: m.name, repoDir: m.projectDir,
    feature: m.feature, published: state.branches?.[m.memberKey]?.published || null }));
}

async function publishStatus(m) {
  if (!m.repoDir || !m.feature) return { remote: null, state: 'none' };
  const recorded = m.published?.remote || null;
  let tips = recorded ? await branchTips(m.repoDir, m.feature, recorded) : null;
  let remote = tips?.remote ? recorded : null;
  if (!remote) {
    remote = (await branchPushedTo(m.repoDir, m.feature))?.remote || null;
    tips = await branchTips(m.repoDir, m.feature, remote);
  }
  if (remote && tips?.remote) {
    const rel = await tipsRelation(m.repoDir, tips.local, tips.remote);
    const moved = rel === 'ahead' || (rel === null && tips.local && tips.local !== tips.remote);
    return { remote, state: moved ? 'moved' : rel === 'diverged' ? 'diverged' : 'published' };
  }
  return { remote: null, state: tips?.local ? 'unpublished' : 'none' };
}

app.get('/api/runs/:id/publish', async (req, res) => {
  const resolved = await ctx.resolvePrPipeline({ ...(req.query || {}), id: req.params.id }, res);
  if (!resolved) return;
  const members = await Promise.all(publishMembers(resolved.state).map(async (m) => ({
    memberKey: m.memberKey, name: m.name, branch: m.feature, ...(await publishStatus(m)), published: m.published,
  })));
  res.json({ ok: true, members });
});

app.post('/api/runs/:id/publish', async (req, res) => {
  const body = req.body || {};
  const resolved = await ctx.resolvePrPipeline({ ...body, id: req.params.id }, res);
  if (!resolved) return;
  const { state } = resolved;
  const runId = state.id || resolved.id;
  if (!ENDED_SET.has(state.status) || ctx.isLiveRun(runId) || ctx.isFinishingRun(runId)) {
    return res.status(409).json({ error: 'Publish is available once the run has finished.' });
  }
  const target = ctx.prTargetFor(state, body.memberKey);
  if (target.error) return badRequest(res, target.error);
  const { repoDir, feature, memberKey } = target;
  if (!repoDir || !feature) return badRequest(res, 'pipeline has no branch to publish');

  const picked = await ctx.pickPrRemotes(body, repoDir);
  if (picked.error) return res.status(picked.status).json({ error: picked.error });
  const { remotes, pushRemote, baseRemote, pushR, baseR } = picked;
  const pushHost = typeof pushR?.host === 'string' ? pushR.host.toLowerCase() : '';
  const baseHost = typeof baseR?.host === 'string' ? baseR.host.toLowerCase() : '';
  const otherHost = pushHost && baseHost && pushHost !== baseHost;
  const refusal = otherHost ? null : ctx.forkPrRefusal(pushR, baseR);
  if (refusal) return res.status(422).json({ error: refusal, kind: 'unsupported' });

  const tips = await branchTips(repoDir, feature, pushRemote);
  if (!tips) return res.status(500).json({ error: `git could not read the branch \`${feature}\`. Try again.` });
  if (!tips.local) return res.status(409).json({ error: `The branch \`${feature}\` is no longer in the repository.` });
  const pushed = await pushBranch(repoDir, feature, pushRemote);
  if (!pushed.ok) return res.status(500).json({ error: `git push failed: ${scrubGitTail(pushed.stderr)}` });

  const by = actorOf(req);
  try {
    updateBranchRecords(runId, [memberKey || 'project'], (br) => {
      br.published = { remote: pushRemote, sha: tips.local, at: new Date().toISOString(), by };
    });
  } catch {}
  const upToDate = tips.remote === tips.local;
  if (!upToDate) {
    const where = memberKey ? ` in \`${target.memberName}\`` : '';
    appendAuditById(runId, tips.remote
      ? `Pushed changes to \`${pushRemote}/${feature}\`${where}${byActor(by)}.`
      : `Branch \`${feature}\` published to \`${pushRemote}\`${where}${byActor(by)}.`, { actor: by });
  }
  if (remotes.length) {
    try { await setPrRemotePrefs(repoDir, { pushRemote, baseRemote }); } catch {}
  }
  ctx.emitChanged('pipelines-changed', 'updated');
  res.json({ ok: true, remote: pushRemote, branch: feature, sha: tips.local, upToDate, ...(memberKey ? { memberKey } : {}) });
});
}
