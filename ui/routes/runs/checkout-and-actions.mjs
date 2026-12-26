import { builtinLaunch, copyCommandText } from '../../../src/core/actions/builtins.mjs';
import { resolveEditorFile } from '../../../src/core/actions/editor-target.mjs';
import { launchAndWatch } from '../../../src/core/actions/launcher.mjs';
import { SETUP_ACTION_ID, memberAliases } from '../../../src/core/actions/model.mjs';
import { instanceIdFor } from '../../../src/core/actions/registry.mjs';
import { runStack, stopStack } from '../../../src/core/actions/stack.mjs';
import { appendAuditById, readMemberPrStates, readPrState } from '../../../src/core/runs/run-record.mjs';
import { checkoutRecordsFor, memberChangeFacts, readRunResultsForRow, runEngineOfRow, bareWorkspaceKey } from '../../../src/core/runs/run-state.mjs';
import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { assertFinishedRow, assertNotResolving, baseMembersOfRow, checkRunBase, pickBaseMember, resolveMark, resolveTaskText, settleResolutions, toRecord, updateRunBranch } from '../../../src/core/base-conflicts.mjs';
import { checkoutPathFor, checkoutRun, checkoutRunUnderLock, discardCheckout, enforceCheckoutCap, forgetDeletedCheckouts, membersOfRow, updateBranchRecords, withRunLock } from '../../../src/core/checkout.mjs';
import { checkoutBlocked } from '../../../src/core/ask/actions-deps.mjs';
import { readActionsMeta, readProjectActions } from '../../../src/core/config.mjs';
import { prAutoView } from '../../../src/core/pr-auto.mjs';
import { attachmentDisposition } from '../../../src/core/download-filename.mjs';
import { branchPushedTo, uncommittedPatch, withRefSnapshot } from '../../../src/core/git-info.mjs';
import { gitBusyError } from '../../../src/core/git-lock.mjs';
import { INTERACTIVE_TTL_MS, branchCheckouts, checkBaseMerge, startConflictMerge, scrubGitText } from '../../../src/core/git-sync.mjs';
import { actorOf, byActor } from '../../../src/core/identity.mjs';
import { FIX_WORKFLOW_ID, getWatch, watchActive } from '../../../src/core/pr-watch.mjs';
import { createPresetFromRun, readRunSetup } from '../../../src/core/run-presets-store.mjs';
import { nextRound, releaseRound, roundOrigin } from '../../../src/core/run-rounds.mjs';
import { readRunTags } from '../../../src/core/run-tags-store.mjs';
import { readRunLabels } from '../../../src/core/run-labels-store.mjs';
import { inheritFromRun } from '../../../src/core/run-inherit.mjs';
import { actionsSettings } from '../../../src/core/settings.mjs';
import { terminalTargets } from '../../../src/core/terminal/context.mjs';
import { readWorkspaceStacks } from '../../../src/core/workspaces.mjs';
import { sanitizeBranchName } from '../../../src/core/worktree.mjs';
import { holderText, holdsWorktree, worktreePathForBranch } from '../../../src/core/worktree-registry.mjs';
import { TRY_STAYS_IN_COPY_TEXT } from '../../../src/shared/workflow-tests/project-text.mjs';
import { isChangedMember } from '../../../src/shared/actions-members.mjs';
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { projectDirForKey } from '../../../src/core/run-resume.mjs';
import { errText, leftOutText } from '../../../src/shared/error-text.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { badRequest, errorResponse, sendMapped } from '../http.mjs';

export function register(app, ctx) {

app.get('/api/runs/:id/terminal', (req, res) => {
  if (!ctx.requireTerminal(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  res.json({ enabled: true, ...terminalTargets(row, { isLive: ctx.isLiveRun }), sessions: ctx.terminals.list().filter((s) => s.runId === row.id) });
});

app.post('/api/runs/:id/terminal', async (req, res) => {
  if (!ctx.requireTerminal(req, res) || !ctx.rejectRawTerminalFields(req, res)) return;
  try {
    const row = ctx.runRowForScope(req, res); if (!row) return;
    const t = terminalTargets(row, { isLive: ctx.isLiveRun });
    const want = typeof req.body?.member === 'string' ? req.body.member : null;
    let m = want ? t.members.find((x) => x.projectKey === want) : (t.members.length === 1 ? t.members[0] : null);
    if (!m) return res.status(400).json({ error: want ? 'That project is not part of this run.' : 'Pick a project: this run has more than one.', code: 'MEMBER_REQUIRED' });
    const by = actorOf(req);
    if (!m.cwd && m.state === 'needs-checkout') {
      let co = null;
      try {
        co = await checkoutRun({ id: row.id, members: [m.projectKey], by, isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
      } catch (e) { return ctx.sendCheckoutError(res, e); }
      for (const x of co.members.filter((y) => y.state === 'checked-out' && !y.external)) ctx.ensureSetup(row.id, x.projectKey, { enabled: ctx.actionsEnabledHere(req) });
      ctx.emitChanged('pipelines-changed', 'updated');
      ctx.emitChanged('actions-changed', 'checkout');
      m = terminalTargets(findPipelineRowById(row.id), { isLive: ctx.isLiveRun }).members.find((x) => x.projectKey === m.projectKey) || m;
    }
    if (!m.cwd) {
      const code = m.state === 'needs-checkout' ? 'NOT_CHECKED_OUT' : 'NO_FOLDER';
      return res.status(409).json({ error: code === 'NOT_CHECKED_OUT' ? 'This run has no branch in this project to open.' : (m.reason || 'This run has no folder.'), code });
    }
    const session = await ctx.terminals.open({ cwd: m.cwd, scope: 'run', label: `${row.title || row.id} · ${m.projectName}`, runId: row.id,
      member: m.projectKey, projectKey: m.projectKey, branch: m.branch, workspace: t.workspace, runLive: t.live, by,
      cols: req.body?.cols, rows: req.body?.rows, actionSnaps: ctx.activeActionSnaps(row.id) });
    appendAuditById(row.id, `Terminal opened${byActor(by)} in ${m.projectName}.`, { actor: by });
    res.status(201).json({ session, warning: m.warning || null });
  } catch (e) { ctx.terminalError(res, e); }
});

function refuseTestTryRow(res, row) {
  if (!row || !row.is_test) return false;
  res.status(409).json({ error: TRY_STAYS_IN_COPY_TEXT, code: 'TEST_TRY' });
  return true;
}

app.post('/api/runs/:id/checkout', async (req, res) => {
  const row = ctx.runRowForScope(req, res); if (!row) return;
  if (refuseTestTryRow(res, row)) return;
  let members = Array.isArray(req.body?.members) ? req.body.members.filter((x) => typeof x === 'string') : null;
  const useExisting = req.body?.useExisting === true;
  if (!useExisting && ENDED_SET.has(row.status)) {
    const all = membersOfRow(row);
    const asked = members ? all.filter((m) => members.includes(m.projectKey)) : row.target === 'workspace' ? all : [];
    const results = await readRunResultsForRow(row);
    const facts = await withRefSnapshot(() => memberChangeFacts(row, asked, results, { live: true }));
    const unchanged = asked.filter((m) => facts.get(m.projectKey)?.affected === false).map((m) => m.projectKey);
    if (unchanged.length && (members || unchanged.length === asked.length)) {
      const error = members ? 'No changes in this project' : 'No project changed in this run';
      return res.status(409).json({ error, code: 'NOT_AFFECTED', members: unchanged });
    }
    if (unchanged.length) members = asked.map((m) => m.projectKey).filter((k) => !unchanged.includes(k));
  }
  try {
    const r = await checkoutRun({ id: row.id, members, by: actorOf(req), isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun,
      useExisting });
    const enabled = ctx.actionsEnabledHere(req);
    for (const m of r.members.filter((x) => x.state === 'checked-out')) ctx.ensureSetup(row.id, m.projectKey, { enabled });
    const { maxCheckouts } = actionsSettings();
    if (maxCheckouts) {
      enforceCheckoutCap({ max: maxCheckouts, busy: ctx.busyActionRunIds([row.id]), stopServices: ctx.stopCheckoutServices })
        .then(({ evicted }) => { if (evicted.length) ctx.emitChanged('pipelines-changed', 'updated'); }).catch(() => {});
    }
    ctx.emitChanged('pipelines-changed', 'updated');
    ctx.emitChanged('actions-changed', 'checkout');
    res.json(r);
  } catch (e) { ctx.sendCheckoutError(res, e); }
});

app.delete('/api/runs/:id/checkout', async (req, res) => {
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const members = Array.isArray(req.body?.members) ? req.body.members : null;
  try {
    const r = await discardCheckout({ id: row.id, members, force: req.body?.force === true, by: actorOf(req),
      stopServices: ctx.stopCheckoutServices });
    ctx.emitChanged('pipelines-changed', 'updated');
    ctx.emitChanged('actions-changed', 'checkout');
    res.json(r);
  } catch (e) { ctx.sendCheckoutError(res, e); }
});

app.get('/api/runs/:id/checkout/diff', async (req, res) => {
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const recs = checkoutRecordsFor(row)?.members || [];
  const member = typeof req.query.member === 'string' ? req.query.member.trim() : '';
  if (!member && recs.length > 1) return badRequest(res, 'member is required for a workspace run');
  const rec = member ? recs.find((m) => m.projectKey === member) : recs[0];
  if (!rec) return res.status(409).json({ error: 'This run is not checked out.', code: 'NOT_CHECKED_OUT' });
  let tmp = null;
  try {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'worca-checkout-diff-'));
    const out = await uncommittedPatch(rec.worktreeDir, { base: 'HEAD', outFile: path.join(tmp, 'uncommitted.patch') });
    if (!out.ok) return res.status(500).json({ error: `git ${out.step} failed: ${scrubGitText(out.message)}`, code: 'DIFF_FAILED' });
    const leftOut = out.missed && scrubGitText(leftOutText(out.missed, rec.worktreeDir));
    if (!out.file && leftOut) return res.status(500).json({ error: leftOut, code: 'DIFF_FAILED' });
    if (!out.file) return res.status(204).end();
    if (leftOut) res.setHeader('X-Diff-Left-Out', encodeURIComponent(leftOut));
    const name = `uncommitted-${String(rec.branch || row.id).replace(/[^a-zA-Z0-9._-]+/g, '-')}.patch`;
    res.setHeader('Content-Disposition', attachmentDisposition(name));
    res.setHeader('Cache-Control', 'no-store');
    res.type('text/x-diff').send(await fsp.readFile(out.file));
  } finally {
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

app.post('/api/runs/:id/setup', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const m = ctx.memberFor(row, req.body?.member);
  if (!m) return badRequest(res, 'member is required for a workspace run');
  if (!ctx.checkoutRecOf(row.id, m.projectKey)) return res.status(409).json({ error: 'Check out the run first.', code: 'NOT_CHECKED_OUT' });
  if (ctx.liveActionsOf(row.id, m.projectKey)) {
    return res.status(409).json({ error: 'Stop the running actions of this project before running setup again.', code: 'SERVICES_RUNNING' });
  }
  ctx.ensureSetup(row.id, m.projectKey, { enabled: true, rerun: true });
  res.status(202).json({ queued: true, instanceId: instanceIdFor(row.id, m.projectKey, SETUP_ACTION_ID) });
});

app.post('/api/runs/:id/actions/:actionId/start', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const m = ctx.memberFor(row, req.body?.member);
  if (!m) return badRequest(res, 'member is required for a workspace run');
  const action = readProjectActions(m.projectKey).actions.find((a) => a.id === req.params.actionId);
  if (!action) return res.status(404).json({ error: 'no such action', code: 'NOT_FOUND' });
  return ctx.startOrQueue(req, res, row, m, action);
});

app.post('/api/runs/:id/actions/:actionId/stop', async (req, res) => {
  if (!ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const m = ctx.memberFor(row, req.body?.member);
  if (!m) return badRequest(res, 'member is required for a workspace run');
  await ctx.actions.stop(instanceIdFor(row.id, m.projectKey, req.params.actionId));
  res.json({ ok: true });
});

app.post('/api/runs/:id/stacks/:stackId/start', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  if (row.target !== 'workspace') return badRequest(res, 'stacks belong to workspace runs');
  const stack = readWorkspaceStacks(bareWorkspaceKey(row)).find((s) => s.id === req.params.stackId);
  if (!stack) return res.status(404).json({ error: 'no such stack', code: 'NOT_FOUND' });
  const key = `${row.id}:${stack.id}`;
  if (['starting', 'running'].includes(ctx.stackStates.get(key)?.status)) return res.json(ctx.stackStates.get(key));
  const members = membersOfRow(row);
  const aliases = memberAliases(members.map((m) => ({ projectKey: m.projectKey, name: m.projectName || path.basename(m.projectDir || '') })));
  const nameOf = Object.fromEntries(members.map((m) => [m.projectKey, m.projectName || m.projectKey]));
  const by = actorOf(req);
  const resolveStep = async (st) => {
    const action = readProjectActions(st.member).actions.find((a) => a.id === st.action) || null;
    let rec = ctx.checkoutRecOf(row.id, st.member);
    if (!rec) {
      try {
        const co = await checkoutRun({ id: row.id, members: [st.member], by, isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
        if (co.members.some((x) => x.projectKey === st.member && x.state === 'no-branch')) {
          return { action, worktreeDir: null, error: `${nameOf[st.member]} has no branch from this run to check out` };
        }
        ctx.emitChanged('pipelines-changed', 'updated');
        ctx.emitChanged('actions-changed', 'checkout');
      } catch (e) {
        return { action, worktreeDir: null, error: `${nameOf[st.member]} could not be checked out: ${errText(e)}` };
      }
      rec = ctx.checkoutRecOf(row.id, st.member);
      if (!rec) return { action, worktreeDir: null, error: `${nameOf[st.member]} is not checked out` };
    }
    const setup = rec.setup?.status;
    if (setup === 'failed') return { action, worktreeDir: null, error: `the setup command of ${nameOf[st.member]} failed; run setup again` };
    const late = ctx.setupLate(rec, row.id, st.member);
    if (late || !['ok', 'none', 'skipped'].includes(setup) || ctx.setupJobs.has(`${row.id}:${st.member}`)) {
      const ok = await ctx.ensureSetup(row.id, st.member, { enabled: true, rerun: setup === 'interrupted' || late });
      if (!ok) return { action, worktreeDir: null, error: `the setup command of ${nameOf[st.member]} did not finish successfully` };
      rec = ctx.checkoutRecOf(row.id, st.member);
    }
    return { worktreeDir: rec?.worktreeDir || null, branch: rec?.branch || null, action };
  };
  // Why: A fresh token per start: with a plain flag, Stop then Start would revive the cancelled old loop.
  const token = {};
  ctx.stackTokens.set(key, token);
  const live = () => ctx.stackTokens.get(key) === token;
  const onState = (s) => { if (live()) ctx.stackStates.set(key, s); ctx.emitChanged('actions-changed', `stack-${s.status}`); };
  onState({ stackId: stack.id, runId: row.id, status: 'starting', step: 0, error: null, instances: [] });
  runStack({ runId: row.id, stack, aliases, registry: ctx.actions, resolveStep, onState, isCancelled: () => !live() })
    // Why: Without the catch a stop that fails inside runStack ends the server.
    .catch(() => {});
  res.json(ctx.stackStates.get(key));
});

app.post('/api/runs/:id/stacks/:stackId/stop', async (req, res) => {
  if (!ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const key = `${row.id}:${req.params.stackId}`;
  const cur = ctx.stackStates.get(key);
  // Why: Before stopStack: a start still in progress would launch its next service after the Stop.
  ctx.stackTokens.delete(key);
  await stopStack(ctx.actions, cur);
  ctx.stackStates.delete(key);
  ctx.emitChanged('actions-changed', 'stack-stopped');
  res.json({ ok: true });
});

const BUILTIN_ROUTE_KEYS = ['editor', 'terminal', 'fileManager'];
app.post('/api/runs/:id/builtins/:builtin', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const key = req.params.builtin;
  if (!BUILTIN_ROUTE_KEYS.includes(key)) return badRequest(res, `built-in must be one of ${BUILTIN_ROUTE_KEYS.join(', ')}`);
  const m = ctx.memberFor(row, req.body?.member);
  if (!m) return badRequest(res, 'member is required for a workspace run');
  if (readProjectActions(m.projectKey).builtins[key] === false) return res.status(409).json({ error: `${key} is turned off for this project`, code: 'DISABLED' });
  const rec = ctx.checkoutRecOf(row.id, m.projectKey);
  if (!rec) return res.status(409).json({ error: 'Check out the run first.', code: 'NOT_CHECKED_OUT' });
  let l;
  try { l = builtinLaunch(key, rec.worktreeDir, ctx.builtins(), { vars: { branch: rec.branch, project: m.projectKey, runId: row.id } }); }
  catch (e) { return res.status(409).json({ error: e.message, code: e.code || 'NOT_AVAILABLE' }); }
  const r = await launchAndWatch(l, { spawn });
  if (!r.ok) return res.status(409).json({ error: `${BUILTIN_NAMES[key] || key} did not open: ${r.error}`, code: 'LAUNCH_FAILED' });
  res.json({ ok: true });
});

const MAX_EDITOR_LINE = 10_000_000;
const EDITOR_FILE_STATUS = { BAD_PATH: 400, PROTECTED_PATH: 400, FILE_NOT_FOUND: 404 };
app.post('/api/runs/:id/open-in-editor', async (req, res) => {
  if (!ctx.requireActions(req, res) || !ctx.noRawCommand(req, res)) return;
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const body = req.body || {};
  const file = body.file;
  const line = body.line;
  if (file !== undefined && (typeof file !== 'string' || !file)) return res.status(400).json({ error: 'file must be a path', code: 'BAD_REQUEST' });
  if (line !== undefined) {
    if (!Number.isInteger(line) || line < 1 || line > MAX_EDITOR_LINE) return res.status(400).json({ error: 'line must be a whole number from 1', code: 'BAD_REQUEST' });
    if (file === undefined) return res.status(400).json({ error: 'line needs a file', code: 'BAD_REQUEST' });
  }
  const editorOff = (pk) => readProjectActions(pk).builtins.editor === false;
  const offError = { error: 'editor is turned off for this project', code: 'DISABLED' };
  let folder; let vars;
  if (body.member === undefined && file === undefined && row.target === 'workspace') {
    if (membersOfRow(row).some((m) => editorOff(m.projectKey))) return res.status(409).json(offError);
    const t = terminalTargets(row, { isLive: ctx.isLiveRun });
    if (t.finished) return badRequest(res, 'member is required for a workspace run');
    const parents = new Set(t.members.map((m) => (m.state === 'worktree' && m.cwd ? path.dirname(m.cwd) : null)));
    const [parent] = parents;
    if (!t.members.length || parents.size !== 1 || !parent || path.basename(parent) !== 'repos') {
      return res.status(409).json({ error: 'This run has no shared folder. Open a file from its list instead.', code: 'NO_FOLDER' });
    }
    folder = parent;
    vars = { runId: row.id };
  } else {
    const m = ctx.memberFor(row, body.member);
    if (!m) return badRequest(res, 'member is required for a workspace run');
    if (editorOff(m.projectKey)) return res.status(409).json(offError);
    const tm = terminalTargets(row, { isLive: ctx.isLiveRun }).members.find((x) => x.projectKey === m.projectKey);
    if (tm?.state === 'needs-checkout') return res.status(409).json({ error: 'Check out the run first.', code: 'NOT_CHECKED_OUT' });
    if (!tm?.cwd) return res.status(409).json({ error: tm?.reason || 'This run has no folder.', code: 'NO_FOLDER' });
    folder = tm.cwd;
    vars = { branch: tm.branch, project: m.projectKey, runId: row.id };
  }
  let target = null;
  if (file !== undefined) {
    try {
      const { abs } = await resolveEditorFile(folder, file);
      target = { file: abs, line: line ?? null };
    } catch (e) {
      if (EDITOR_FILE_STATUS[e?.code]) return sendMapped(res, e, EDITOR_FILE_STATUS[e.code], { code: e.code });
      throw e;
    }
  }
  let l;
  try { l = builtinLaunch('editor', folder, ctx.builtins(), { vars, target }); }
  catch (e) { return res.status(409).json({ error: e.message, code: e.code || 'NOT_AVAILABLE' }); }
  const r = await launchAndWatch(l, { spawn });
  if (!r.ok) return res.status(409).json({ error: `Editor did not open: ${r.error}`, code: 'LAUNCH_FAILED' });
  res.json({ ok: true });
});

const BUILTIN_NAMES = { editor: 'Editor', terminal: 'Terminal', fileManager: 'The file manager' };

app.get('/api/runs/:id/actions', async (req, res) => {
  const row = ctx.runRowForScope(req, res); if (!row) return;
  const all = membersOfRow(row);
  const finished = ENDED_SET.has(row.status);
  const results = await readRunResultsForRow(row);
  const facts = await withRefSnapshot(() => memberChangeFacts(row, all, results, { live: finished }));
  const totals = { members: all.length, changed: 0, files: null, added: null, removed: null };
  const addTo = (k, v) => { if (v != null) totals[k] = (totals[k] ?? 0) + (v | 0); };
  const members = await Promise.all(all.map(async (m) => {
    const cfg = readProjectActions(m.projectKey);
    const rec = checkoutRecordsFor(row)?.members.find((x) => x.projectKey === m.projectKey) || null;
    const pushed = m.br?.feature && m.projectDir ? await branchPushedTo(m.projectDir, m.br.feature) : null;
    const held = !rec && m.br?.feature && m.projectDir ? await worktreePathForBranch(m.projectDir, m.br.feature).catch(() => null) : null;
    const state = !m.br?.feature ? 'no-branch' : rec ? 'checked-out' : 'not-checked-out';
    const f = facts.get(m.projectKey) || { affected: null, files: null, added: null, removed: null, workMode: 'git' };
    if (isChangedMember({ affected: f.affected, state, workMode: f.workMode })) {
      totals.changed += 1;
      addTo('files', f.files); addTo('added', f.added); addTo('removed', f.removed);
    }
    return { projectKey: m.projectKey, projectName: m.projectName, projectDir: m.projectDir, state, branch: m.br?.feature || null,
      ...(held && holdsWorktree(held) ? { heldBy: held } : {}),
      affected: f.affected, files: f.files, added: f.added, removed: f.removed, workMode: f.workMode,
      worktreeDir: m.projectDir ? checkoutPathFor(row, m) : null, checkout: rec, pushed,
      setupQueued: ctx.setupJobs.has(`${row.id}:${m.projectKey}`),
      copyCommand: m.br?.feature && m.projectDir ? copyCommandText({ projectDir: m.projectDir, branch: m.br.feature, pushed }) : null,
      setup: cfg.setup, actions: cfg.actions.map(({ id, label, kind, openUrl }) => ({ id, label, kind, openUrl })),
      builtins: Object.entries(ctx.builtins()).filter(([k, v]) => v && cfg.builtins[k] !== false).map(([k, v]) => ({ key: k, label: v.label })) };
  }));
  res.json({
    enabled: ctx.actionsEnabledHere(req), runStatus: row.status, finished,
    workspace: row.target === 'workspace',
    checkoutBlocked: checkoutBlocked(row),
    estimate: { lastSetupMs: (() => { const pk = all[0]?.projectKey; return pk ? readActionsMeta(pk).lastSetupMs || null : null; })() },
    members, totals,
    stacks: row.target === 'workspace' ? readWorkspaceStacks(bareWorkspaceKey(row)) : [],
    stackStates: [...ctx.stackStates.values()].filter((s) => s.runId === row.id),
    instances: ctx.actions.listFor(row.id),
  });
});

const BASE_ERR_STATUS = { NOT_FOUND: 404, MEMBER_REQUIRED: 400, BAD_REQUEST: 400, NOT_FINISHED: 409, UP_TO_DATE: 409,
  CONFLICTS: 409, NOT_CONFLICTING: 409, NO_BRANCH: 409, DIRTY: 409, IN_USE: 409, MOVED: 409, IDENTITY: 409,
  BRANCH_CHECKED_OUT: 409, BRANCH_OUT_OF_REACH: 409, RETAINED: 409, BRANCH_MISSING: 409, TARGET_EXISTS: 409, RESOLVING: 409,
  UNSUPPORTED_BRANCH: 409, PR_OPEN: 409, PR_FIXING: 409, PR_MERGED: 409, PR_CLOSED: 409, TEST_TRY: 409, GIT_BUSY: 409, CHECK_FAILED: 502 };
function sendBaseError(res, e) {
  sendMapped(res, e, BASE_ERR_STATUS[e?.code] || 500, { code: e?.code || 'ERROR',
    ...(e?.baseCheck ? { baseCheck: e.baseCheck } : {}), ...(e?.holder ? { holder: e.holder } : {}),
    ...(e?.runId ? { runId: e.runId } : {}) });
}
const bodyMember = (req) => (typeof req.body?.member === 'string' && req.body.member ? req.body.member : null);
const publicMember = ({ tree, ...m }) => m;
const mockOfRow = (row) => { try { return JSON.parse(row.resume_point || 'null')?.mock === true; } catch { return false; } };
const resolveRunActive = (runId) => { const e = ctx.runs.get(runId); return !!e && !e.settled; };
function openPrOfMember(row, m) {
  const pr = row.target === 'workspace' ? readMemberPrStates(row.id)[m.projectKey] : readPrState(row.id);
  return pr?.url && pr.state === 'OPEN' ? pr : null;
}
function finalPrOfMember(row, m) {
  const pr = row.target === 'workspace' ? readMemberPrStates(row.id)[m.projectKey] : readPrState(row.id);
  const state = pr?.url ? String(pr.state || '').toUpperCase() : '';
  return state === 'MERGED' || state === 'CLOSED' ? state : null;
}
function assertPrNotFinal(row, m) {
  const state = finalPrOfMember(row, m);
  if (!state) return;
  const word = state === 'MERGED' ? 'merged' : 'closed';
  throw Object.assign(new Error(`The pull request of \`${m.br.feature}\` is ${word}: its branch is final, so it is not checked, updated or resolved here.`),
    { code: state === 'MERGED' ? 'PR_MERGED' : 'PR_CLOSED' });
}
function assertNoPrFix(row, m) {
  const pr = openPrOfMember(row, m);
  if (pr && watchActive(getWatch(pr.url))) {
    throw Object.assign(new Error(`A Watch PR fix run is working on \`${m.br.feature}\`. Wait for it to finish.`), { code: 'PR_FIXING' });
  }
}

app.post('/api/runs/:id/base-check', async (req, res) => {
  try {
    const row = ctx.runRowForScope(req, res); if (!row) return;
    if (refuseTestTryRow(res, row)) return;
    assertFinishedRow(row, { isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
    const member = bodyMember(req);
    if (member && !membersOfRow(row).some((x) => x.projectKey === member)) {
      return res.status(400).json({ error: 'That project is not part of this run.', code: 'MEMBER_REQUIRED' });
    }
    const by = actorOf(req);
    const auto = req.body?.auto === true;
    const asked = baseMembersOfRow(row).filter((x) => !member || x.projectKey === member);
    const open = asked.filter((x) => !finalPrOfMember(row, x));
    if (!auto && asked.length && !open.length) assertPrNotFinal(row, asked[0]);
    if (!auto) for (const m of open) assertNoPrFix(row, m);
    const { members: checked } = await checkRunBase(row.id, { members: open.map((x) => x.projectKey), by, maxAgeMs: auto ? INTERACTIVE_TTL_MS : 0 });
    const nowFinal = open.filter((x) => finalPrOfMember(row, x));
    const members = checked.filter((m) => !nowFinal.some((x) => x.projectKey === m.projectKey));
    if (!auto && nowFinal.length && !members.length) assertPrNotFinal(row, nowFinal[0]);
    const settled = auto ? {} : await settleResolutions(row.id, members, { by, isActive: resolveRunActive });
    ctx.emitChanged('pipelines-changed', 'updated');
    res.json({ ok: true, members: members.map((m) => ({ ...publicMember(m), baseCheck: settled[m.projectKey]?.baseCheck || m.baseCheck })), settled });
  } catch (e) { sendBaseError(res, e); }
});

app.post('/api/runs/:id/update-branch', async (req, res) => {
  try {
    const row = ctx.runRowForScope(req, res); if (!row) return;
    if (refuseTestTryRow(res, row)) return;
    const r = await updateRunBranch({ id: row.id, member: bodyMember(req), by: actorOf(req), isLive: ctx.isLiveRun,
      isFinishing: ctx.isFinishingRun, isActive: resolveRunActive, assertFree: (r0, m) => { assertPrNotFinal(r0, m); assertNoPrFix(r0, m); } });
    ctx.emitChanged('pipelines-changed', 'updated');
    res.json({ ok: true, ...r });
  } catch (e) { sendBaseError(res, e); }
});

app.post('/api/runs/:id/resolve-pipeline', async (req, res) => {
  try {
    await withRunLock(req.params.id, async () => {
    const row = ctx.runRowForScope(req, res); if (!row) return;
    if (refuseTestTryRow(res, row)) return;
    assertFinishedRow(row, { isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
    const m = pickBaseMember(row, bodyMember(req));
    assertNotResolving(m, resolveRunActive);
    assertPrNotFinal(row, m);
    if (openPrOfMember(row, m)) {
      return res.status(409).json({ error: `\`${m.br.feature}\` has an open pull request: use Resolve on its row in the Overview tab.`, code: 'PR_OPEN' });
    }
    if (sanitizeBranchName(m.br.feature) !== m.br.feature) {
      return res.status(409).json({ error: `A run cannot continue on \`${m.br.feature}\`: its name is not one Worca creates. Resolve it in a terminal.`, code: 'UNSUPPORTED_BRANCH' });
    }
    const by = actorOf(req);
    const c = await checkBaseMerge(m.projectDir, { base: m.br.source, feature: m.br.feature, remote: m.remote, maxAgeMs: INTERACTIVE_TTL_MS });
    const rec = toRecord(c, by);
    updateBranchRecords(row.id, [m.projectKey], (br) => { br.baseCheck = rec; });
    if (c.status !== 'conflicts') {
      return res.status(409).json({ error: c.status === 'clean' ? 'The merge is clean: use Update branch.' : `Nothing to resolve (${c.status}).`,
        code: 'NOT_CONFLICTING', baseCheck: rec });
    }
    await forgetDeletedCheckouts({ projectDir: m.projectDir, branch: m.br.feature });
    const holders = await branchCheckouts(m.projectDir, m.br.feature);
    if (holders === null || holders.length) {
      const gone = holders?.[0] && !holdsWorktree(holders[0]);
      return res.status(409).json({ error: `\`${m.br.feature}\` is checked out${holders?.[0] ? ` in ${holderText(holders[0])}` : ''}. ${gone ? 'The' : 'Discard that checkout first: the'} new run needs its own worktree.`,
        code: 'BRANCH_CHECKED_OUT', ...(holders?.[0] ? { holder: holders[0] } : {}) });
    }
    // Why: Before the last PR check: a merge recorded during a later await would be missed.
    const parentInputs = await inheritFromRun({}, row.id);
    try { assertPrNotFinal(row, m); } catch (e) { await parentInputs.drop(); throw e; }
    const parentTags = readRunTags(row.id);
    const parentLabels = readRunLabels(row.id);
    const body = {
      ...parentInputs.body,
      projectDir: m.projectDir,
      title: `Resolve conflicts with ${c.base}: ${row.title || m.br.feature}`.slice(0, 200),
      prompt: resolveTaskText({ check: rec, feature: m.br.feature, title: row.title, prompt: row.prompt }),
      workflowId: FIX_WORKFLOW_ID,
      humanInLoop: false,
      sourceBranch: m.br.source,
      featureBranch: m.br.feature,
      syncBeforeStart: false,
      // Why: A sandbox cannot bring a merge commit back, so the saved default environment must not apply.
      execEnv: 'local',
      ...(row.guardrails_id ? { guardrailsId: row.guardrails_id } : {}),
      engine: runEngineOfRow(row),
      ...(mockOfRow(row) ? { mock: true } : {}),
      ...(parentTags.length ? { tags: parentTags } : {}),
      ...(parentLabels.length ? { labels: parentLabels } : {}),
    };
    // Why: Marked before the start: the new run's own end settles this mark, and it can come first.
    const mark = resolveMark('pipeline', rec, { by });
    updateBranchRecords(row.id, [m.projectKey], (br) => { br.baseResolve = mark; });
    let roundOf = null;
    try { const origin = roundOrigin(row.id); roundOf = { pipelineId: origin, round: nextRound(origin), request: `Resolve conflicts with ${c.base}`.slice(0, 200), by: 'resolve' }; } catch { roundOf = null; }
    let out;
    try {
      out = await ctx.startRunAs(req, body, { _resolveOf: { runId: row.id, member: m.projectKey }, ...(roundOf ? { _roundOf: roundOf } : {}),
        ...(parentInputs.extrasPaths.length ? { _extrasPaths: parentInputs.extrasPaths, _dropOnceCopied: parentInputs.drop } : {}),
        ...(typeof rec.baseRef === 'string' ? { _mergeIn: { ref: rec.baseRef } } : {}) });
    } catch (e) { out = { status: 500, body: errorResponse(e).body }; }
    if (out.status !== 200 || !out.body?.runId) {
      await parentInputs.drop();
      if (roundOf) releaseRound(roundOf.pipelineId, roundOf.round);
      updateBranchRecords(row.id, [m.projectKey], (br) => { if (br.baseResolve?.at === mark.at && !br.baseResolve.runId) delete br.baseResolve; });
      return res.status(out.status === 200 ? 500 : out.status).json(out.body || { error: 'the run did not start' });
    }
    updateBranchRecords(row.id, [m.projectKey], (br) => { if (br.baseResolve?.at === mark.at) br.baseResolve.runId = out.body.runId; });
    const where = row.target === 'workspace' ? ` in \`${m.projectName}\`` : '';
    appendAuditById(row.id, `Started a run to resolve the conflicts with \`${c.baseRef}\` on \`${m.br.feature}\`${where}${byActor(by)}.`, { actor: by });
    ctx.emitChanged('pipelines-changed', 'updated');
    res.json({ ok: true, runId: out.body.runId });
    });
  } catch (e) { sendBaseError(res, e); }
});

app.post('/api/runs/:id/resolve-terminal', async (req, res) => {
  if (!ctx.requireTerminal(req, res) || !ctx.rejectRawTerminalFields(req, res)) return;
  try {
    await withRunLock(req.params.id, async () => {
    const row = ctx.runRowForScope(req, res); if (!row) return;
    if (refuseTestTryRow(res, row)) return;
    assertFinishedRow(row, { isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun });
    const m = pickBaseMember(row, bodyMember(req));
    // Why: Without this, useExisting would link the folder in which a live resolve run is working.
    assertNotResolving(m, resolveRunActive);
    assertPrNotFinal(row, m);
    assertNoPrFix(row, m);
    const by = actorOf(req);
    const c = await checkBaseMerge(m.projectDir, { base: m.br.source, feature: m.br.feature, remote: m.remote, maxAgeMs: INTERACTIVE_TTL_MS });
    const rec = toRecord(c, by);
    updateBranchRecords(row.id, [m.projectKey], (br) => { br.baseCheck = rec; });
    if (c.status !== 'conflicts') {
      return res.status(409).json({ error: c.status === 'clean' ? 'The merge is clean: use Update branch.' : `Nothing to resolve (${c.status}).`, code: 'NOT_CONFLICTING', baseCheck: rec });
    }
    const co = await checkoutRunUnderLock({ id: row.id, members: [m.projectKey], by, isLive: ctx.isLiveRun, isFinishing: ctx.isFinishingRun, useExisting: true });
    for (const x of co.members.filter((y) => y.state === 'checked-out' && !y.external)) ctx.ensureSetup(row.id, x.projectKey, { enabled: ctx.actionsEnabledHere(req) });
    const t = terminalTargets(findPipelineRowById(row.id), { isLive: ctx.isLiveRun });
    const tm = t.members.find((x) => x.projectKey === m.projectKey);
    if (!tm?.cwd) return res.status(409).json({ error: 'This run has no checkout to open.', code: 'NO_FOLDER' });
    assertPrNotFinal(row, m);
    const merge = await startConflictMerge(tm.cwd, { feature: m.br.feature, baseSha: c.baseSha, baseRef: c.baseRef, remote: c.remote });
    const busy = merge.ok ? null : gitBusyError(merge.error);
    if (busy) throw busy;
    if (!merge.ok) return res.status(merge.kind === 'failed' ? 500 : 409).json({ error: scrubGitText(merge.error), code: merge.kind === 'dirty' ? 'DIRTY' : merge.kind === 'in-use' ? 'IN_USE' : 'MERGE_FAILED' });
    updateBranchRecords(row.id, [m.projectKey], (br) => { br.baseResolve = resolveMark('terminal', rec, { by }); });
    const session = await ctx.terminals.open({ cwd: tm.cwd, scope: 'run', label: `Resolve conflicts · ${tm.projectName}`, runId: row.id,
      member: tm.projectKey, projectKey: tm.projectKey, branch: tm.branch, workspace: t.workspace, runLive: false, by,
      cols: req.body?.cols, rows: req.body?.rows, actionSnaps: ctx.activeActionSnaps(row.id) });
    // Why: A shell without command marks rejects here; an unhandled rejection would end the server.
    ctx.terminals.runCommand(session.id, 'git status', { by, source: 'worca', cwd: tm.cwd }).catch(() => {});
    appendAuditById(row.id, `Started merging \`${c.baseRef}\` into \`${m.br.feature}\` in a terminal${byActor(by)} (${merge.files.length} conflicting file(s)).`, { actor: by });
    ctx.emitChanged('pipelines-changed', 'updated');
    res.status(201).json({ session, conflicts: merge.files, worktreeDir: tm.cwd, started: merge.started });
    });
  } catch (e) {
    if (e?.code && BASE_ERR_STATUS[e.code]) return sendBaseError(res, e);
    ctx.terminalError(res, e);
  }
});

async function runPresetScope(kind, target) {
  if (kind === undefined || kind === 'global') return { kind: 'global', ref: null };
  if (kind !== target.kind) return null;
  if (kind === 'project') return ctx.presetScopeOf({ kind: 'project', projectDir: await projectDirForKey(target.ref) });
  return ctx.presetScopeOf({ kind: 'workspace', workspaceId: target.ref });
}

app.get('/api/pipelines/:id/setup', (req, res) => {
  const run = readRunSetup(req.params.id);
  if (run === undefined) return res.status(404).json({ error: 'run not found' });
  res.json({ setup: run.setup, target: run.target });
});

app.get('/api/pipelines/:id/pr-auto', (req, res) => {
  if (!findPipelineRowById(req.params.id)) return res.status(404).json({ error: 'run not found' });
  res.json({ prAuto: prAutoView(req.params.id) });
});

app.post('/api/pipelines/:id/preset', async (req, res) => {
  try {
    const body = req.body || {};
    const run = readRunSetup(req.params.id);
    if (run === undefined) return res.status(404).json({ error: 'run not found' });
    if (!run.setup) throw Object.assign(new Error('This run started before Worca kept run setups, so there is nothing to save'), { code: 'NO_RUN_SETUP' });
    const scope = await runPresetScope(body.scope && body.scope.kind, run.target);
    if (!scope) return badRequest(res, 'scope names a project or workspace worca does not know');
    res.status(201).json({ preset: createPresetFromRun(req.params.id, { name: body.name, scope }, { owner: ctx.askViewer(req) }) });
  } catch (err) {
    if (!res.headersSent) ctx.sendPresetError(res, err);
  }
});
}
