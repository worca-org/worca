// ui/server/memory.mjs — what the memory routes share with the rest: the scope a request names, the warning about a team's
// memory, and the tidy-up run.
import { listProjects } from '../../src/core/projects.mjs';
import { MEMORY_DEFRAG_WORKFLOW_ID } from '../../src/core/workflows.mjs';
import { PROJECT_KEY_RE } from '../../src/core/store.mjs';
import { GLOBAL_SCOPE, projectScope } from '../../src/core/memory-store.mjs';
import { queueTeamChanges } from '../../src/core/memory-team.mjs';
import { resolveIdentity } from '../../src/core/identity.mjs';
import { badRequest } from '../routes/http.mjs';

export function createMemory(ctx) {
const teamWarn = (err) => console.warn(`[worca-ui] team memory: ${err && err.message ? err.message : err}`);

/** Ask's remember/forget (MCP child or relay) is the same scope change a REST write makes: broadcast it, and — team
 *  memory 1a — queue it for an opted-in project. The scope key and name come from worca's OWN tool result; both are
 *  shape-checked here (and queueTeamChanges re-validates the name). Exported through _testing. */
function askMemoryMutation({ scope, name = null, threadId = null } = {}) {
  const projectKeyOf = typeof scope === 'string' && scope.startsWith('projects/') && PROJECT_KEY_RE.test(scope.slice('projects/'.length)) ? scope.slice('projects/'.length) : null;
  if (scope === 'global' || projectKeyOf) emitMemoryChanged(scope);
  if (projectKeyOf && typeof name === 'string' && name) {
    queueTeamChanges(projectKeyOf, [name], { source: `ask:${threadId || 'unknown'}` }).catch(teamWarn);
  }
}

/** Thread-less, seq-less frame (B5): an Ask tool, a REST write or a run that mounted memory
 *  changed a scope; open Memory views refetch. Best effort. Exported through _testing. */
function emitMemoryChanged(scopeKeyStr) {
  try { ctx.broadcast({ type: 'memory-changed', scope: scopeKeyStr }); return true; } catch { return false; }
}

/** { scope, key, project } for the global family or a REGISTERED project key; null ⇒ 404.
 *  `family` is passed by registerMemoryRoutes rather than inferred (I2-#19): express populates
 *  `req.params.key` only for the `projects/:key` prefix, so `req.params.key === undefined` WOULD
 *  separate the two registrations — an implicit path-shape coincidence where one named argument
 *  reads as intent. The two prefixes never collide: every second segment is a literal. */
async function resolveMemoryScope(req, family) {
  if (family === 'global') return { scope: GLOBAL_SCOPE, key: 'global', project: null };
  const key = String(req.params.key || '');
  if (!PROJECT_KEY_RE.test(key)) return null;           // the shape store.mjs#projectKey produces
  const p = (await listProjects()).find((x) => x.key === key);
  if (!p) return null;
  return { scope: projectScope(key), key: `projects/${key}`, project: { key: p.key, name: p.name, path: p.path } };
}

/** Start a defragment run through the ONE run start (§7.3): the wrapper only builds the body. */
async function defragRequest(req, res, { memoryScope, projectKey: key }) {
  if (!PROJECT_KEY_RE.test(String(key || ''))) return res.status(404).json({ error: 'project not found' });
  const p = (await listProjects()).find((x) => x.key === key);
  if (!p) return res.status(404).json({ error: 'project not found' });
  if (!p.exists) return badRequest(res, `project path is missing: ${p.path}`);   // else startRun would mkdir it
  const { status, body } = await ctx.startRun({
    projectDir: p.path,
    prompt: memoryScope === 'global' ? 'Defragment global memory.' : `Defragment the memory of project ${p.name}.`,
    title: memoryScope === 'global' ? 'Memory defragment (global)' : `Memory defragment: ${p.name}`,
    workflowId: MEMORY_DEFRAG_WORKFLOW_ID,
    guardrailsId: 'normal',
    memoryScope,
    ...(req.body && req.body.mock === true ? { mock: true } : {}),
  }, { caller: resolveIdentity(req) });
  return res.status(status).json(body);
}

return { teamWarn, askMemoryMutation, emitMemoryChanged, resolveMemoryScope, defragRequest };
}
