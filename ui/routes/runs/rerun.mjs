import { findPipelineRowById } from '../../../src/core/runs/run-rows.mjs';
import { listArtifacts, openArtifactUnder, resolveIndexedArtifactFileForRow } from '../../../src/core/runs/artifact-index.mjs';
import { resolveRerunOf, bareWorkspaceKey } from '../../../src/core/runs/run-state.mjs';
import { readRunPlan } from '../../../src/core/run-plan.mjs';
import { RUN_PLAN_MAX_CHARS, parsePlanRef, planCopyName } from '../../../src/shared/plan-input.mjs';
import { presetRefusals } from '../../../src/core/run-presets-check.mjs';
import { readRunSetup } from '../../../src/core/run-presets-store.mjs';
import { assertRunnableWorkflow } from '../../../src/core/workflows.mjs';
import { readGuardrailSet } from '../../../src/core/guardrail-store.mjs';
import { isNoProjectKey } from '../../../src/core/store.mjs';
import { RERUN_ENDED, RERUN_NOT_ENDED, RERUN_TEST_TRY } from '../../../src/shared/run-rerun.mjs';
import { projectDirForKey } from '../../../src/core/run-resume.mjs';
import { goneWorkflowText } from '../../../src/shared/workflow-capabilities.mjs';
import { badRequest } from '../http.mjs';

export function rerunOfGuard(ctx, req, res, next) {
  const id = req.body && req.body.rerunOf;
  if (id === undefined) return next();
  if (id === null || id === '') { delete req.body.rerunOf; return next(); }
  const row = typeof id === 'string' ? findPipelineRowById(id) : null;
  if (!row) return res.status(400).json({ error: 'rerun-source-not-found', message: 'The run this was copied from is gone; start it as a new run.' });
  if (row.is_test === 1) return res.status(409).json({ error: 'rerun-test-try', message: RERUN_TEST_TRY });
  if (!row.deleted_at && (!RERUN_ENDED.has(row.status) || ctx.isLiveRun(row.id))) return res.status(409).json({ error: 'run-not-ended', message: RERUN_NOT_ENDED });
  req.body.rerunOf = row.id;
  if (readRunSetup(row.id)?.setup?.noCheckoutSettings === true) req.body.noCheckoutSettings = true;
  next();
}

function endedRowOf(ctx, req, res) {
  const row = findPipelineRowById(req.params.id);
  if (!row || row.deleted_at) { res.status(404).json({ error: 'run not found' }); return null; }
  if (row.is_test === 1) { res.status(409).json({ error: 'rerun-test-try', message: RERUN_TEST_TRY }); return null; }
  if (!RERUN_ENDED.has(row.status) || ctx.isLiveRun(row.id)) { res.status(409).json({ error: 'run-not-ended', message: RERUN_NOT_ENDED }); return null; }
  return row;
}

async function extrasOf(row) {
  let names = null;
  if (typeof row.extras_names === 'string') {
    try { const v = JSON.parse(row.extras_names); if (Array.isArray(v)) names = v.filter((n) => typeof n === 'string' && n); } catch { names = null; }
  }
  if (!names) {
    names = (await listArtifacts(row.id)).filter((a) => a.kind === 'extra' && a.relPath.startsWith('extras/')).map((a) => a.relPath.slice('extras/'.length));
  }
  const ref = parsePlanRef(row.plan_ref);
  if (ref) names = names.filter((n) => n !== planCopyName(ref.sha256));
  const extras = await Promise.all(names.map(async (name) => ({ name, available: !!(await resolveIndexedArtifactFileForRow(row, `extras/${name}`)) })));
  return { extras, extrasLost: !names.length && row.extras_names == null && !!row.archived_at };
}

async function brokenFor(ctx, setup, scope, target) {
  const refusals = await presetRefusals(setup || {}, await ctx.presetCheckCtx(scope, target, setup || {}, { probeEngine: false }));
  return setup ? refusals : refusals.filter((b) => b.item === scope.kind);
}

export async function recoveredSetupOf(row) {
  const recovered = {};
  const lost = [];
  let template = null;
  try { template = JSON.parse(row.stepper || 'null')?.template || null; } catch { template = null; }
  const gone = goneWorkflowText(template?.id);
  if (!gone && template && typeof template.id === 'string' && template.id) {
    try { await assertRunnableWorkflow(template.id); recovered.workflowId = template.id; }
    catch { lost.push(`workflow "${template.name || template.id}"`); }
  }
  if (typeof row.guardrails_id === 'string' && row.guardrails_id) {
    if (await readGuardrailSet(row.guardrails_id).catch(() => null)) recovered.guardrailsId = row.guardrails_id;
    else lost.push(`guardrails "${row.guardrails_id}"`);
  }
  if (gone) lost.push(gone);
  return { recovered, lost };
}

const PLAN_CHANGED = 'The plan\'s source has changed or is gone: this run gets the copy the earlier run was given.';
const PLAN_GONE = 'The earlier run\'s plan is gone. Choose a plan before you start.';

async function planCopyText(row, ref) {
  const hit = await resolveIndexedArtifactFileForRow(row, `extras/${planCopyName(ref.sha256)}`);
  const fh = hit ? await openArtifactUnder(hit.base, hit.rel).catch(() => null) : null;
  if (!fh) return null;
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > 4 * RUN_PLAN_MAX_CHARS) return null;
    const text = (await fh.readFile()).toString('utf8');
    return text.trim() ? text : null;
  } catch { return null; } finally { await fh.close().catch(() => {}); }
}

async function rerunPlanOf(row, target) {
  const ref = parsePlanRef(row.plan_ref);
  if (!ref) return null;
  const source = ref.from === 'run' ? resolveRerunOf(ref.run) : null;
  const show = { name: ref.name, ...(source && source.exists && source.title ? { runTitle: source.title } : {}) };
  const original = ref.from === 'run' ? { artifact: { run: ref.run, path: ref.path } } : ref.from === 'file' ? { file: ref.path } : null;
  if (original) {
    const read = await readRunPlan(original, target).catch(() => null);
    if (read && read.sha256 === ref.sha256) return { send: original, show };
  }
  const copy = await planCopyText(row, ref);
  if (copy === null) return { send: null, show: { ...show, note: PLAN_GONE } };
  return { send: { text: copy }, show: original ? { ...show, note: PLAN_CHANGED } : show };
}
const withPlan = (plan) => (plan ? { plan } : {});

export function register(app, ctx) {

app.get('/api/pipelines/:id/rerun', async (req, res) => {
  try {
    const row = endedRowOf(ctx, req, res);
    if (!row) return;
    const { setup, target: t } = readRunSetup(row.id);
    const fallback = setup ? {} : await recoveredSetupOf(row);
    if (isNoProjectKey(t.ref)) {
      const broken = await brokenFor(ctx, setup, { kind: 'global', ref: null }, { projectDir: '' });
      return res.json({ prompt: row.prompt ?? '', title: row.title ?? null, target: { kind: 'none', ref: null, projectDir: null, workspaceId: null }, setup, ...fallback, broken, ...(await extrasOf(row)), ...withPlan(await rerunPlanOf(row, {})) });
    }
    const workspaceId = t.kind === 'workspace' ? (bareWorkspaceKey(row) || t.ref) : null;
    const dir = t.kind === 'project' ? await projectDirForKey(t.ref) : null;
    const target = t.kind === 'workspace' ? { kind: 'workspace', ref: t.ref, projectDir: null, workspaceId }
      : { kind: 'project', ref: t.ref, projectDir: dir, workspaceId: null };
    const broken = await brokenFor(ctx, setup, { kind: t.kind, ref: workspaceId || t.ref }, workspaceId ? { workspaceId } : { projectDir: dir || '' });
    const planTarget = workspaceId ? { workspaceId } : { projectDir: dir, projectKey: t.ref };
    res.json({ prompt: row.prompt ?? '', title: row.title ?? null, target, setup, ...fallback, broken, ...(await extrasOf(row)), ...withPlan(await rerunPlanOf(row, planTarget)) });
  } catch (err) {
    console.error('[rerun] read', err);
    res.status(500).json({ error: 'could not check the earlier run' });
  }
});

app.post('/api/pipelines/:id/rerun/check', async (req, res) => {
  try {
    const row = endedRowOf(ctx, req, res);
    if (!row) return;
    const body = req.body || {};
    const workspaceId = typeof body.workspaceId === 'string' && body.workspaceId ? body.workspaceId : null;
    const noProject = body.noProject === true;
    const scope = await ctx.presetScopeOf(workspaceId ? { kind: 'workspace', workspaceId } : noProject ? { kind: 'global' } : { kind: 'project', projectDir: body.projectDir });
    if (!scope) return badRequest(res, 'target names a project or workspace worca does not know');
    res.json({ broken: await brokenFor(ctx, body.targetOnly === true ? null : readRunSetup(row.id).setup, scope, workspaceId ? { workspaceId } : { projectDir: noProject ? '' : body.projectDir }) });
  } catch (err) {
    console.error('[rerun] check', err);
    res.status(500).json({ error: 'could not check the earlier run' });
  }
});
}
