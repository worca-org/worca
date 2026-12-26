import { readProjectDefaultTags, stepSlotDefaults, projectRolesFor } from '../../../src/core/config.mjs';
import { MODEL_ROLES, resolveRolePick } from '../../../src/core/model-roles.mjs';
import { MODEL_ENGINES } from '../../../src/core/model-env.mjs';
import { resolveRunExecEnv, resolveSetting } from '../../../src/core/settings-cascade.mjs';
import { scopePrSetting } from '../../../src/core/pr-auto.mjs';
import { WORKSPACE_KEY_RE, readWorkspace, primeGitRepoFacts } from '../../../src/core/workspaces.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { cardBranchGate, targetsForBody } from '../../../src/core/chat-source-branch-gate.mjs';
import { badRequest } from '../http.mjs';

async function effectiveRoles(projectDir) {
  const out = {};
  for (const engine of MODEL_ENGINES) {
    let roles;
    try { ({ roles } = await projectRolesFor(engine, projectDir)); } catch { roles = undefined; }
    out[engine] = Object.fromEntries(MODEL_ROLES.map((role) => {
      const pick = resolveRolePick(engine, role, roles ? { roles } : {});
      if (!pick) return [role, { source: 'tool-decides' }];
      return [role, pick.kind === 'cli-decides' ? { source: 'cli-decides' } : { model: pick.model, source: pick.kind }];
    }));
  }
  return out;
}

export function register(app, ctx) {

app.get('/api/run-defaults', async (req, res) => {
  const raw = typeof req.query.projectDir === 'string' && req.query.projectDir ? req.query.projectDir : null;
  const projectDir = raw ? ctx.resolveProjectDir(raw) : null;
  if (raw && !projectDir) return badRequest(res, 'invalid projectDir');
  const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId ? req.query.workspaceId : null;
  if (workspaceId && !(WORKSPACE_KEY_RE.test(workspaceId) && await readWorkspace(workspaceId))) return badRequest(res, 'invalid workspaceId');
  if (projectDir) await primeGitRepoFacts([projectDir]);
  const result = resolveSetting('run.engine', projectDir ? { projectDir } : null);
  const key = projectDir ? projectKey(projectDir) : null;
  const exec = resolveRunExecEnv(projectDir ? { projectDir } : {});
  res.json({ engine: { value: result.value, source: result.source },
    steps: Object.fromEntries(MODEL_ENGINES.map((e) => [e, stepSlotDefaults(e, { projectDir })])),
    execEnv: { value: exec.execEnv, source: exec.source },
    projectKey: key,
    tags: key ? readProjectDefaultTags(key) : [],
    pr: await scopePrSetting({ projectDir, workspaceId }),
    effectiveRoles: await effectiveRoles(projectDir),
    chatSourceBranch: cardBranchGate(await targetsForBody({ projectDir, workspaceId })) });
});
}
