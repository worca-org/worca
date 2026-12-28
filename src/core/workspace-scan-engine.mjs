import { assertWorkspaceScanInput } from './settings.mjs';
import { resolveScanModels, pickEngine } from './workspace-scan-run.mjs';
import { scanFallbackPicks } from './model-roles.mjs';
import { selectRunEngine } from './engines/index.mjs';

export function scanEngineFor(body, { workspace = null, settingsPick = null, runEngineDefault } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  if (b.engine !== undefined && b.engine !== null && typeof b.engine !== 'string') return { error: 'engine must be a string' };
  const named = (pick) => (pick && typeof pick.engine === 'string' && pick.engine.trim() ? pick.engine.trim() : '');
  const chosen = (typeof b.engine === 'string' && b.engine.trim())
    || named(b.models) || named(workspace && workspace.scanModels) || named(settingsPick);
  try { return { engine: selectRunEngine(chosen || runEngineDefault()) }; } catch (err) { return { error: err.message }; }
}

export function scanPickUsable(pick, models, engine, allowNullScan = false) {
  if (!pick || typeof pick !== 'object' || pickEngine(pick) !== engine) return false;
  if (!Array.isArray(models) || !models.length) return true;
  try { assertWorkspaceScanInput(engine !== 'claude' ? { ...pick, engine } : pick, models, { allowNullScan }); return true; } catch { return false; }
}

export async function scanModelsForScan({ body, projectPaths, workspace = null, engine = 'claude' }, deps) {
  const models = await deps.listModels(deps.primaryMemberOf(projectPaths));
  const settingsPick = deps.workspaceScanModels();
  const wsPick = workspace && workspace.scanModels ? workspace.scanModels : null;
  if (engine === 'claude') {
    const pick = await deps.modelForJob('workspaceScan', { engine: 'claude', scope: { workspace: true }, own: settingsPick ? { model: settingsPick.scanModel } : null });
    if (pick.refusal && !(body && body.models) && !scanPickUsable(wsPick, models, 'claude')) return { refusal: pick.refusal, models };
    const rolePick = deps.resolveJobModel('workspaceScan', { scope: { workspace: true }, own: null });
    const roleScan = rolePick.source === 'role' || rolePick.source === 'cli-decides' ? deps.jobScanModels(null, deps.defaults, rolePick) : null;
    if (workspace && !(body && body.models) && !scanPickUsable(wsPick, models, 'claude') && !scanPickUsable(roleScan, models, 'claude', true)) {
      return { needsModel: true, models };
    }
    return resolveScanModels({
      engine, explicit: body && body.models,
      stored: deps.jobScanModels(settingsPick, deps.defaults, pick), storedSource: settingsPick ? 'settings' : pick.source === 'worca-default' ? 'default' : 'role',
      workspacePick: wsPick, models,
    });
  }
  const out = resolveScanModels({
    engine, explicit: body && body.models, workspacePick: wsPick, stored: settingsPick, storedSource: 'settings',
    fallbacks: scanFallbackPicks(engine, { claudeAuth: deps.claudeAuth }), models,
  });
  return out.needsModel ? { ...out, models } : out;
}
