import { gitState, GIT_MISSING } from '../core/git-available.mjs';
import { workModeOfRow } from '../core/project-kind.mjs';
import { fmtUsd } from '../shared/format.mjs';
import { flagArgs } from './args.mjs';
import { attachAndDrive, awaitBackgroundChecks, signalExitCode, budgetRefusalDetail, drainTeamPushes } from './shared.mjs';

export async function resumeRun(argv, { out, c, fail, warnCli } = {}) {
  const a = flagArgs(argv, {
    value: ['--reason', '--engine', '--model', '--effort', '--confirm-model'],
    bool: ['--mock', '--yes', '--non-interactive', '--ignore-cost-cap', '--past-team-cap', '--allow-unguarded-engine'],
  }, () => {});
  const id = (a._[0] || '').trim();
  if (!id) {
    process.stderr.write('usage: worca resume <pipelineId> [--mock] [--yes] [--engine <name>] [--model <id> [--effort <e>]] [--confirm-model <id>] [--allow-unguarded-engine] [--ignore-cost-cap] [--past-team-cap [--reason "<why>"]]\n');
    return 1;
  }
  const mock = !!a.mock;
  const auto = !!(a.yes || a['non-interactive']);
  const ignoreCap = !!a['ignore-cost-cap'];
  const pastTeamCap = !!a['past-team-cap'];
  const policyReason = a.reason ?? null;
  const engine = a.engine ?? null;
  const allowUnguardedEngine = !!a['allow-unguarded-engine'];

  const model = (a.model ?? '').trim();
  const effort = (a.effort ?? '').trim();
  if ('model' in a && !model) { process.stderr.write('worca resume: --model needs a model id\n'); return 1; }
  const confirmModel = (a['confirm-model'] ?? '').trim();
  if ('confirm-model' in a && !confirmModel) { process.stderr.write('worca resume: --confirm-model needs a model id\n'); return 1; }
  if (mock) process.env.WORCA_MOCK = '1';

  const { readPipelineForResume, reconcileStaleRunning } = await import('../core/runs/run-ownership.mjs');
  try {
    const { reconciled } = reconcileStaleRunning({ liveIds: [] });
    if (reconciled) process.stdout.write(`reaped ${reconciled} interrupted pipeline(s)\n`);
  } catch {}
  const saved = readPipelineForResume(id);
  if (!saved) {
    process.stderr.write(`pipeline ${id} not found\n`);
    return 1;
  }
  if (workModeOfRow(saved.row) === 'git' && !(await gitState()).available) { process.stderr.write(`worca: ${GIT_MISSING.message}\n`); return 1; }
  if (saved.row.is_test) {
    process.stderr.write(`pipeline ${id}: a test try cannot be resumed: finish the rest from its test\n`);
    return 1;
  }
  if (saved.row.status !== 'paused' && saved.row.status !== 'interrupted') {
    process.stderr.write(`pipeline ${id} is "${saved.row.status}", not resumable (paused/interrupted only)\n`);
    return 1;
  }
  if (!saved.resumePoint) {
    process.stderr.write(`pipeline ${id} has no resume point\n`);
    return 1;
  }
  if (saved.resumePoint.version !== 2) {
    const { V1_RUN_RETIRED } = await import('../core/db.mjs');
    process.stderr.write(`worca resume: ${V1_RUN_RETIRED}\n`);
    return 2;
  }
  const { ResumeError, goneTextOfPoint, missingCheckout, resumeTargetDirs } = await import('../core/run-resume.mjs');
  const goneText = goneTextOfPoint(saved.resumePoint);
  if (goneText) { process.stderr.write(`worca resume: ${goneText}\n`); return 2; }
  try {
    const { sweepV1Runs } = await import('../core/db.mjs');
    const swept = sweepV1Runs();
    if (swept.length) out(`retired ${swept.length} run(s) paused on the v1 engine`);
  } catch {}
  if (saved.row.archived_at) {
    process.stderr.write('worca resume: pipeline is archived\n');
    return 1;
  }
  if (confirmModel) {
    const { checkConfirmModel } = await import('../core/model-guard.mjs');
    const refusal = checkConfirmModel(saved.resumePoint, { confirmModel, ...(model ? { model } : {}) });
    if (refusal) { process.stderr.write(`worca resume: ${refusal.body.error}\n`); return 1; }
  }
  if (model) {
    const { catalogHasModel, modelRunsOn, enginesOfModel } = await import('../core/config.mjs');
    const target = engine || saved.resumePoint?.claude?.engine || 'claude';
    if (!catalogHasModel(model)) { process.stderr.write(`worca resume: unknown model "${model}"; add it to the catalog first\n`); return 1; }
    if (modelRunsOn(model, target) === false) {
      process.stderr.write(`worca resume: model "${model}" runs on ${(enginesOfModel(model) || []).join(' or ')}, not on ${target}\n`);
      return 1;
    }
  }
  const { planWeeklyScan, refusesScanResume } = await import('./hindsight.mjs');
  if (await refusesScanResume(saved, { out, c })) return 1;
  const { setCostCapOverride, readCostCapOverride } = await import('../core/cost-budget.mjs');
  const { checkBudget, checkTeamTotal } = await import('../core/run-start-checks.mjs');
  const { budget, blocked } = checkBudget();
  if (blocked) {
    process.stderr.write(`worca: total cost limit reached: ${budgetRefusalDetail(budget)}. `
      + 'Raise it: worca config set totalCostLimitUsd <usd>\n');
    return 1;
  }

  const spentSoFar = Number(saved.row.total_cost_usd || 0);
  if (budget.pipelineLimitUsd != null && spentSoFar >= budget.pipelineLimitUsd
      && !ignoreCap && !readCostCapOverride(id)) {
    process.stderr.write(`worca: pipeline cost limit reached: ${fmtUsd(spentSoFar, { round: 'fixed' })} spent `
      + `>= ${fmtUsd(budget.pipelineLimitUsd, { round: 'fixed' })} cap. Resume anyway: worca resume ${id} --ignore-cost-cap\n`);
    return 1;
  }

  let projectDir; let workspace;
  try {
    ({ projectDir, workspace } = await resumeTargetDirs(saved, { cwdFallback: true, cwd: process.cwd() }));
  } catch (err) {
    if (!(err instanceof ResumeError)) throw err;
    process.stderr.write(`worca resume: ${err.body.error || err.message}\n`);
    return 1;
  }

  {
    const { checkTeamPipelineGate } = await import('../core/policy/gate.mjs');
    const { teamRunDiscover } = await import('../core/git-free/team-repo.mjs');
    const target = workspace ? { workspaceId: workspace.id } : { projectDir };
    const totalGate = await checkTeamTotal(target, { pastTeamCap, reason: policyReason, unattended: auto, discover: teamRunDiscover(workModeOfRow(saved.row), projectDir) });
    if (totalGate.blocked) {
      process.stderr.write(`worca: ${totalGate.error}. ${totalGate.code === 'reason_required' ? 'Add --reason "<why>".' : `Continue: worca resume ${id} --past-team-cap [--reason "<why>"]`}\n`);
      return 1;
    }
    const pipeGate = checkTeamPipelineGate(totalGate.caps, { pipelineId: id, spentSoFar, pastTeamCap, reason: policyReason, unattended: auto });
    if (pipeGate.blocked) {
      process.stderr.write(`worca: ${pipeGate.error}. ${pipeGate.code === 'reason_required' ? 'Add --reason "<why>".' : `Continue: worca resume ${id} --past-team-cap [--reason "<why>"]`}\n`);
      return 1;
    }
  }

  const { createOrchestratorFor } = await import('../core/engine-select.mjs');
  const orch = await createOrchestratorFor({
    projectDir,
    ...(workspace ? { workspace } : {}),
    claude: { mock, ...(engine ? { engine } : {}), ...(allowUnguardedEngine ? { allowUnguardedEngine: true } : {}), ...(model ? { model, ...(effort ? { effort } : {}), modelForAll: true } : {}) },
    auto,
    resume: saved,
    ...(confirmModel ? { confirmModel } : {}),
  });
  const missing = missingCheckout(saved.row);
  if (missing) { process.stderr.write(`worca resume: ${missing}\n`); return 1; }
  const engineRefusal = await orch.engineResumeRefusal();
  if (engineRefusal) { process.stderr.write(`worca resume: ${engineRefusal.error}\n`); return 1; }
  const execRefusal = orch.execEnvStartRefusal();
  if (execRefusal) { process.stderr.write(`worca resume: ${execRefusal}\n`); return 1; }
  if (ignoreCap) setCostCapOverride(id);
  let code;
  try {
    code = await attachAndDrive(orch, { auto }, () => orch.resume(), { out, c, fail, ...(warnCli ? { warnCli } : {}) });
    code = signalExitCode(await awaitBackgroundChecks(orch), code);
  } catch (err) {
    if (err?.code !== 'RESUME_CLAIM_LOST') throw err;
    process.stderr.write(err.rowStatus === 'running'
      ? `worca resume: ${id} is already being resumed (it is running)\n`
      : `worca resume: ${id} is no longer resumable (it is ${err.rowStatus})\n`);
    return 1;
  }
  planWeeklyScan(orch);
  await drainTeamPushes();
  return code;
}
