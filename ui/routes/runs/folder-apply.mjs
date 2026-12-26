import { join } from 'node:path';
import { findPipelineRowById, runDirForRow } from '../../../src/core/runs/run-rows.mjs';
import { folderApplyRetainFor } from '../../../src/core/runs/run-state.mjs';
import { readPipelineStateById } from '../../../src/core/runs/run-lookup.mjs';
import { uncommittedCheckoutsOf, withRunLock } from '../../../src/core/checkout.mjs';
import { FolderApplyError, applyFolderChanges, discardFolderChanges, folderMemberTarget, planFolderApply, readFolderChanges, releaseFolderCopy } from '../../../src/core/folder-apply.mjs';
import { readRegularText } from '../../../src/core/folder-copy.mjs';
import { releaseFolderMember } from '../../../src/core/folder-members.mjs';
import { removingWorktreesIn } from '../../../src/core/worktree-registry.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { displayPath, worcaHome } from '../../../src/core/projects.mjs';
import { sendError } from '../http.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';

export function register(app, ctx) {
function sendFolderError(res, e) {
  if (e instanceof FolderApplyError) return res.status(e.status).json({ error: e.message, code: e.code, ...(e.state ? { state: e.state } : {}) });
  return sendError(res, e);
}
async function folderRouteTarget(req, res, { finished = false } = {}) {
  const row = findPipelineRowById(req.params.id);
  if (!row || row.archived_at) { res.status(404).json({ error: 'pipeline not found' }); return null; }
  const pipelineDir = await runDirForRow(row);
  const t = folderMemberTarget(readPipelineStateById(row.id), req.query.memberKey || null, pipelineDir);
  // Why: The status reads ended while the teardown still works in the copy: an Apply or Discard would race it.
  if (finished && (ctx.isFinishingRun(row.id) || !ENDED_SET.has(row.status))) {
    res.status(409).json({ error: 'The run has not finished.', code: 'RUN_NOT_FINISHED' });
    return null;
  }
  return { row, pipelineDir, t };
}
app.get('/api/runs/:id/changes', async (req, res) => {
  try {
    const g = await folderRouteTarget(req, res);
    if (!g) return;
    const c = await readFolderChanges(g.t);
    if (!c) return res.status(404).json({ error: 'no changes' });
    res.json(c);
  } catch (e) { sendFolderError(res, e); }
});
app.get('/api/runs/:id/changes/patch', async (req, res) => {
  try {
    const g = await folderRouteTarget(req, res);
    if (!g) return;
    let text;
    try { text = await readRegularText(g.t.files.patch); } catch { return res.status(404).json({ error: 'no changes' }); }
    res.type('text/plain').send(text);
  } catch (e) { sendFolderError(res, e); }
});
app.get('/api/runs/:id/apply-plan', async (req, res) => {
  try {
    const g = await folderRouteTarget(req, res, { finished: true });
    if (!g) return;
    const plan = await planFolderApply(g.t);
    res.json({ target: plan.target, displayTarget: displayPath(g.t.realDir), add: plan.add, update: plan.update, delete: plan.delete, skipped: plan.skipped });
  } catch (e) { sendFolderError(res, e); }
});
for (const verb of ['apply', 'discard']) {
  app.post(`/api/runs/:id/${verb}`, async (req, res) => {
    try {
      const g = await folderRouteTarget(req, res, { finished: true });
      if (!g) return;
      const by = actorOf(req);
      const out = await withRunLock(g.row.id, async () => {
        const st = readPipelineStateById(g.row.id);
        const t = folderMemberTarget(st, req.query.memberKey || null, g.pipelineDir);
        await ctx.stopMemberServices(g.row.id, st?.target === 'workspace' ? t.memberKey : undefined);
        const r = verb === 'apply'
          ? await applyFolderChanges(t, { pipelineId: g.row.id, by })
          : await discardFolderChanges(t, { pipelineId: g.row.id, by });
        if (st?.target === 'workspace') {
          const row = findPipelineRowById(g.row.id);
          const pendingMembers = [...(folderApplyRetainFor(row)?.members || []), ...(await uncommittedCheckoutsOf(row)).map((worktreeDir) => ({ worktreeDir }))];
          await removingWorktreesIn(join(worcaHome(), 'runs', g.row.id), (st.projects || []).map((p) => p?.projectDir),
            () => releaseFolderMember({ worcaHome: worcaHome(), pipelineId: g.row.id, pipelineDir: g.pipelineDir, memberKey: t.memberKey, pendingMembers }));
        }
        else await releaseFolderCopy(g.row.id, g.pipelineDir);
        return r;
      });
      ctx.emitChanged('pipelines-changed', 'updated');
      res.json(out);
    } catch (e) { sendFolderError(res, e); }
  });
}
}
