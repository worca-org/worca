// ui/public/action-errors.mjs — runs redesign §5a.2: a failed action says what failed and what to do. One wording for
// the Runs list, groups, schedules, the chat card and the run / group pages.
const UNREACHABLE = "Worca's server could not be reached";
/** No answer to a change. Perhaps only the answer was lost, or an earlier part of the same save is stored: this never
 *  says that nothing was changed. */
export const UNREACHABLE_DETAIL = `${UNREACHABLE}. Once the connection is back, check what was changed before you try again.`;
/** No answer to a read (GET): there is nothing to check. */
export const UNREACHABLE_READ = `${UNREACHABLE}. Try again once the connection is back.`;
const NEXT = {
  404: 'Reload the list to see what is there now.',
  409: 'Reload the list, then try again.',
  403: 'Ask an admin for access.',
};

/** The Error of a refused request: the server's words, else its number, with the `status`, the refusal's `code` and the
 *  whole parsed body as `data`. */
export function httpError(res, body = {}) {
  const e = new Error((body && body.error) || `The server answered ${res.status}.`);
  e.status = res.status;
  e.code = body ? body.code : undefined;
  e.data = body;
  return e;
}

/** A failed request's words as a reason inside another sentence ("Saved, but …: disk full"): without the full stop, and
 *  without the next step after a lost connection, which is for that sentence to say. */
export const bareReason = (text) => (text === UNREACHABLE_DETAIL || text === UNREACHABLE_READ ? UNREACHABLE : String(text ?? '').replace(/\.$/, ''));

// Status 0 is an error http.mjs already worded: read as a network failure, so the sentence is not said twice.
const isNetwork = (err) => err instanceof TypeError || (err && err.status === 0)
  || /failed to fetch|networkerror|load failed|network request failed/i.test(String(err && err.message));

/** `what` completes "Could not …" ("archive the selected runs"); `err` an Error, a string reason, or anything else.
 *  `next` replaces the next step where the usual one would be false (the archive Undo). */
export function actionError(what, err, { next = '' } = {}) {
  const title = `Could not ${what}`;
  if (isNetwork(err)) return { tone: 'err', title, detail: next ? `${UNREACHABLE}. ${next}` : err.message === UNREACHABLE_READ ? UNREACHABLE_READ : UNREACHABLE_DETAIL };
  const msg = String((err && err.message) || err || '').trim().replace(/\.+$/, '');
  const status = err && typeof err === 'object' ? err.status : undefined;
  return { tone: 'err', title, detail: `${msg || 'Unknown error'}. ${next || NEXT[status] || 'Nothing was changed; try again.'}` };
}
