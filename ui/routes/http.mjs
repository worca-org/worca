// ui/routes/http.mjs — the one rule that turns a route error into its JSON answer. The global error handler in
// ui/server.mjs sends every uncaught route error through it, so a route throws instead of catching: the scrub and
// the status policy live here once.
import { errText } from '../../src/shared/error-text.mjs';
import { scrubGitText } from '../../src/core/git-sync.mjs';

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
