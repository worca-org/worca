import { ActionConfigError } from '../../../src/core/actions/model.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { retainedWorkFor } from '../../../src/core/runs/run-state.mjs';
import { checkoutRun, membersOfRow } from '../../../src/core/checkout.mjs';
import { readActionsMeta, readProjectActions, writeProjectActions } from '../../../src/core/config.mjs';
import { getDb } from '../../../src/core/db.mjs';
import { gitAvailable } from '../../../src/core/git-available.mjs';
import { actorOf } from '../../../src/core/identity.mjs';
import { actionsSettings } from '../../../src/core/settings.mjs';
import { PROJECT_KEY_RE } from '../../../src/core/store.mjs';
import { findBranchWorktree, listBranchWorktrees } from '../../../src/core/terminal/store.mjs';
import { enforceBranchWorktreeCap, openBranchWorktree, removeBranchWorktree } from '../../../src/core/terminal/worktrees.mjs';
import { currentBranch, listLocalBranches } from '../../../src/core/worktree.mjs';
import { projectDirForKey } from '../../../src/core/run-resume.mjs';
import { ENDED, sqlStatuses } from '../../../src/shared/run-status.mjs';
import { badRequest, sendError } from '../http.mjs';

export function register(app, ctx) {

app.get('/api/projects/:key/terminal', async (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    const [branches, current] = await Promise.all([listLocalBranches(p.path), currentBranch(p.path)]);
    res.json({ enabled: true, projectKey: p.key, dir: p.path, branches, current, worktrees: listBranchWorktrees(p.key),
      sessions: ctx.terminals.list().filter((s) => (s.scope === 'project' || s.scope === 'branch') && s.projectKey === p.key) });
  } catch (e) { ctx.terminalError(res, e); }
});

app.post('/api/projects/:key/terminal', async (req, res) => {
  if (!ctx.requireTerminal(req, res) || !ctx.rejectRawTerminalFields(req, res)) return;
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    const by = actorOf(req);
    if (req.body?.branch == null) {
      const branch = await currentBranch(p.path);
      const session = await ctx.terminals.open({ cwd: p.path, scope: 'project', label: branch ? `${p.name} · ${branch}` : p.name, projectKey: p.key,
        branch, by, cols: req.body?.cols, rows: req.body?.rows });
      return res.status(201).json({ session, warning: null });
    }
    if (!gitAvailable()) return ctx.gitMissing(res);
    const wt = await openBranchWorktree({ projectKey: p.key, projectDir: p.path, branch: req.body?.branch, by });
    let session;
    try {
      session = await ctx.terminals.open({ cwd: wt.dir, scope: 'branch', label: `${p.name} · ${wt.branch}`, projectKey: p.key,
        branch: wt.branch, by, cols: req.body?.cols, rows: req.body?.rows });
    } catch (e) {
      if (!wt.reused) {
        await removeBranchWorktree(wt.dir, { projectDirOf: projectDirForKey, isBusy: () => ctx.terminals.busyDirs().has(wt.dir) })
          .catch((err) => console.warn(`[worca-ui] terminal: could not remove ${wt.dir}: ${err?.message || err}`));
      }
      throw e;
    }
    const { maxCheckouts } = actionsSettings();
    if (maxCheckouts) await enforceBranchWorktreeCap({ max: maxCheckouts, busyDirs: () => ctx.terminals.busyDirs(), projectDirOf: projectDirForKey });
    res.status(201).json({ session, warning: wt.warning || null });
  } catch (e) { ctx.terminalError(res, e); }
});

app.delete('/api/projects/:key/terminal/worktrees', async (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  if (typeof req.body?.branch !== 'string') return res.status(400).json({ error: 'That is not a branch name worca can open.', code: 'BAD_BRANCH' });
  try {
    const p = await ctx.tmProject(req, res); if (!p) return;
    const w = findBranchWorktree(p.key, req.body.branch);
    if (!w) return res.status(404).json({ error: 'No worca folder for that branch.', code: 'NOT_FOUND' });
    if (ctx.terminals.busyDirs().has(w.dir)) return res.status(409).json({ error: 'A terminal is still open in this folder. Close it first.', code: 'IN_USE' });
    const r = await removeBranchWorktree(w.dir, { force: req.body?.force === true, projectDirOf: projectDirForKey,
      isBusy: () => ctx.terminals.busyDirs().has(w.dir) });
    if (r.removed) return res.json({ removed: true });
    const WORKTREE_REMOVE_REASON = { dirty: ['DIRTY', 'This folder has uncommitted changes.'],
      'in-use': ['IN_USE', 'A terminal is still open in this folder. Close it first.'],
      'unpushed-commits': ['UNPUSHED_COMMITS', 'This folder has commits that are not on any branch. Removing it would lose them.'] };
    const [code, msg] = WORKTREE_REMOVE_REASON[r.reason] || ['NOT_REMOVED', `The folder could not be removed (${r.reason}).`];
    res.status(409).json({ error: msg, code });
  } catch (e) { ctx.terminalError(res, e); }
});

app.get('/api/projects/:key/actions', async (req, res) => {
  const p = await ctx.tmProject(req, res); if (!p) return;
  res.json({ config: readProjectActions(p.key), detected: ctx.builtins(), meta: { lastSetupMs: readActionsMeta(p.key).lastSetupMs || null },
    enabled: ctx.actionsEnabledHere(req) });
});

app.put('/api/projects/:key/actions', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return ctx.refuseAgentCaller(res);
  const p = await ctx.tmProject(req, res); if (!p) return;
  try {
    res.json(writeProjectActions(p.key, req.body || {}));
  } catch (e) {
    if (e instanceof ActionConfigError) return res.status(400).json({ error: e.message, code: 'BAD_REQUEST', field: e.field });
    sendError(res, e);
  }
});

app.post('/api/projects/:key/actions/:actionId/try', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  if (!PROJECT_KEY_RE.test(req.params.key)) return badRequest(res, 'invalid project key');
  const row = getDb().prepare(`SELECT * FROM pipelines WHERE project_key = ? AND target = 'project' AND archived_at IS NULL AND is_test IS NULL
      AND status IN (${sqlStatuses(ENDED)}) ORDER BY started_at DESC LIMIT 25`).all(req.params.key)
    .find((r) => membersOfRow(r)[0]?.br?.feature && !retainedWorkFor(r) && !ctx.isLiveRun(r.id));
  if (!row) return res.status(404).json({ error: 'No finished run yet.', code: 'NO_FINISHED_RUN' });
  const action = readProjectActions(req.params.key).actions.find((a) => a.id === req.params.actionId);
  if (!action) return res.status(404).json({ error: 'no such action', code: 'NOT_FOUND' });
  try {
    if (!ctx.checkoutRecOf(row.id, req.params.key)) await checkoutRun({ id: row.id, by: actorOf(req), isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
  } catch (e) { return ctx.sendCheckoutError(res, e); }
  const m = ctx.memberFor(findPipelineRowById(row.id), req.params.key);
  return ctx.startOrQueue(req, res, row, m, action, { runId: row.id, histKey: row.project_key });
});
}
