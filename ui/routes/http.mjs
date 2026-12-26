import { errText } from '../../src/shared/error-text.mjs';
import { PROJECT_KEY_RE } from '../../src/shared/project-key.mjs';
import { scrubGitText } from '../../src/core/git-sync.mjs';
import { normalizeProjectPath } from '../../src/core/projects.mjs';
import { WORKSPACE_KEY_RE } from '../../src/core/workspaces.mjs';

const isPlainObject = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

export function errorResponse(err) {
  const exposed = err != null && err.expose === true;
  if (!exposed && err != null && err.syscall) {
    const code = typeof err.code === 'string' && err.code ? err.code : null;
    return { status: 500, body: { error: `the data could not be read or saved${code ? ` (${code})` : ''}`, ...(code ? { code } : {}) } };
  }
  const status = exposed && Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
  const body = { error: scrubGitText(errText(err)) || 'internal error' };
  if (exposed && typeof err.code === 'string' && err.code) body.code = err.code;
  if (exposed && isPlainObject(err.extra)) {
    for (const [k, v] of Object.entries(err.extra)) if (!Object.hasOwn(body, k) && k !== 'code' && k !== '__proto__') body[k] = v;
  }
  return { status, body };
}

export function sendError(res, err) {
  if (res.headersSent) return;
  const { status, body } = errorResponse(err);
  res.status(status).json(body);
}

export function sendMapped(res, err, status, extra = {}) {
  if (res.headersSent) return;
  const own = status === 500 || (status > 500 && typeof err?.path === 'string');
  const body = own ? errorResponse(err).body : { error: scrubGitText(errText(err)) || 'internal error' };
  res.status(status).json({ ...body, ...extra });
}

export function badRequest(res, message) {
  res.status(400).json({ error: message });
}

export function parseRunScope(query) {
  const workspaceId = typeof query.workspaceId === 'string' ? query.workspaceId.trim() : '';
  const projectKey = typeof query.projectKey === 'string' ? query.projectKey.trim() : '';
  const projectDir = normalizeProjectPath(query.projectDir);
  // Why: The store joins an id or key to its path as it is, so a malformed one could leave the store folder.
  if ((workspaceId && !WORKSPACE_KEY_RE.test(workspaceId)) || (projectKey && !PROJECT_KEY_RE.test(projectKey))) {
    return { ok: false, status: 404, error: 'pipeline not found' };
  }
  if (!workspaceId && !projectKey && !projectDir) {
    return { ok: false, status: 400, error: 'workspaceId, projectKey or projectDir is required' };
  }
  return { ok: true, scope: { workspaceId, projectKey, projectDir } };
}

export const keyParam = (name) => (req, res) => {
  const key = req.params[name];
  if (typeof key === 'string' && PROJECT_KEY_RE.test(key)) return key;
  res.status(404).json({ error: 'pipeline not found' });
  return null;
};

export const optBool = (body, name) => (body[name] === undefined || typeof body[name] === 'boolean' ? '' : `${name} must be a boolean`);

export const optStr = (body, name, max) => (body[name] == null || (typeof body[name] === 'string' && body[name].length <= max) ? ''
  : `${name} must be a string of at most ${max} characters`);
