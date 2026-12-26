// ui/routes/http.mjs — the one rule that turns a route error into its JSON answer. The global error handler in
// ui/server.mjs sends every uncaught route error through it, so a route throws instead of catching: the scrub and
// the status policy live here once.
// Beside it stand the readers every feature's routes share: which run a query names, a store key in a path, a body field.
import { errText } from '../../src/shared/error-text.mjs';
import { PROJECT_KEY_RE } from '../../src/shared/project-key.mjs';
import { scrubGitText } from '../../src/core/git-sync.mjs';
import { normalizeProjectPath } from '../../src/core/projects.mjs';
import { WORKSPACE_KEY_RE } from '../../src/core/workspaces.mjs';

const isPlainObject = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/**
 * The answer for a thrown value, as { status, body }.
 * - Status: an integer `err.status` from 400 to 599 counts only when `err.expose === true` (body-parser sets it on
 *   its 4xx; Worca's route error classes set it). Anything else is 500, so a status that came from an upstream
 *   service (a 401 from a provider) never becomes the route's own.
 * - Body: `{ error }` with the message scrubbed of credentials and tokens, plus `code` when the error is exposed and
 *   names one, plus the fields of a plain `err.extra` object. `err.body` is never sent.
 * - A file system error that is not exposed answers its code only: its message carries an absolute path.
 */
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
    // extra adds fields; it never replaces the message or the code above, nor names a code the error has not got
    for (const [k, v] of Object.entries(err.extra)) if (!Object.hasOwn(body, k) && k !== 'code' && k !== '__proto__') body[k] = v;
  }
  return { status, body };
}

/** Send errorResponse(err) on `res`; once the headers are out there is nothing left to answer with. */
export function sendError(res, err) {
  if (res.headersSent) return;
  const { status, body } = errorResponse(err);
  res.status(status).json(body);
}

/**
 * The answer of a route that maps its own error codes to a status: `{ error, ...extra }`, the text scrubbed like
 * errorResponse's. A 500, and a file error under any 5xx, answers errorResponse's text, so no local path goes out; a
 * 502 to 504 names the service that failed. Nothing is sent once the headers are out.
 */
export function sendMapped(res, err, status, extra = {}) {
  if (res.headersSent) return;
  const own = status === 500 || (status > 500 && typeof err?.path === 'string');
  const body = own ? errorResponse(err).body : { error: scrubGitText(errText(err)) || 'internal error' };
  res.status(status).json({ ...body, ...extra });
}

/** A bad request: 400 with the sentence a person reads. */
export function badRequest(res, message) {
  res.status(400).json({ error: message });
}

/**
 * Which saved run a query names: `?workspaceId=`, `?projectKey=` or `?projectDir=`, read in that order.
 * A malformed id or key reads as a run that does not exist (404), so it never becomes part of a path; no name at all is
 * the caller's mistake (400). Writes no response: `{ ok: false, status, error }` is the answer the route sends.
 * @param {Record<string, unknown>} query
 * @returns {{ ok: true, scope: { workspaceId: string, projectKey: string, projectDir: string|null } } | { ok: false, status: number, error: string }}
 */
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

/**
 * A reader of one path parameter that must be a project's store key: `keyParam('key')(req, res)` is the key, or null
 * once 404 `pipeline not found` has been sent. For the saved-run routes; the team routes answer a bad key with their
 * own 400.
 */
export const keyParam = (name) => (req, res) => {
  const key = req.params[name];
  if (typeof key === 'string' && PROJECT_KEY_RE.test(key)) return key;
  res.status(404).json({ error: 'pipeline not found' });
  return null;
};

/** What is wrong with a yes/no field of a body that may be left out, as a sentence; '' when it is fine. */
export const optBool = (body, name) => (body[name] === undefined || typeof body[name] === 'boolean' ? '' : `${name} must be a boolean`);

/** What is wrong with a text field of a body that may be left out or null, as a sentence; '' when it is fine. */
export const optStr = (body, name, max) => (body[name] == null || (typeof body[name] === 'string' && body[name].length <= max) ? ''
  : `${name} must be a string of at most ${max} characters`);
