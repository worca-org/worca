import { checkInside, outsideAllowedMessage } from '../../../src/core/fs-scope.mjs';
import { listProjects } from '../../../src/core/projects.mjs';
import { IMPORT_MAX_INPUTS, importCandidates, parsePathList } from '../../../src/core/workspace-import.mjs';
import { badRequest } from '../http.mjs';

export function register(app, ctx) {
app.post('/api/workspaces/import-candidates', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.paths !== undefined && !Array.isArray(body.paths)) return badRequest(res, 'paths must be an array of paths');
  if (body.text !== undefined && typeof body.text !== 'string') return badRequest(res, 'text must be a string');
  const inputs = [...new Set([
    ...(body.paths || []).filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()),
    ...parsePathList(body.text || '', IMPORT_MAX_INPUTS),
  ])];
  if (!inputs.length) return badRequest(res, 'give at least one path (paths or text)');
  if (inputs.length > IMPORT_MAX_INPUTS) return badRequest(res, `at most ${IMPORT_MAX_INPUTS} paths per import`);
  const roots = ctx.fsLimitedHere(req) ? await ctx.fsAllowedRoots() : null;
  const outsideProblem = roots ? async (p) => ((await checkInside(p, roots)).inside ? null : outsideAllowedMessage(p)) : null;
  res.json(await importCandidates(inputs, { depth: body.depth === 2 ? 2 : 1, projects: await listProjects(), outsideProblem }));
});
}
