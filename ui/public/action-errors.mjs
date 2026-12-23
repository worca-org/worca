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
// Any other status is an answer, whatever its words are.
const isNetwork = (err) => !(err && err.status > 0) && (err instanceof TypeError || (err && err.status === 0)
  || /failed to fetch|networkerror|load failed|network request failed/i.test(String(err && err.message)));

/** Whether a change got no answer, so that nobody knows if it was made. `why` is the status of the answer (0 for none),
 *  the error it threw, or the words of that error. A read that got none changed nothing. */
export const lostAnswer = (why) => (why && typeof why === 'object'
  ? why.message === UNREACHABLE_DETAIL || (Boolean(isNetwork(why)) && why.message !== UNREACHABLE_READ)
  : why === 0 || why === UNREACHABLE_DETAIL);

/** The title over a change that failed: `refused` for the server's no, `lost` when no answer came. `why` as in lostAnswer. */
export const failedTitle = (why, refused = 'Not saved', lost = 'It may not have been saved') => (lostAnswer(why) ? lost : refused);

/** The words of a failed change: never the browser's own "Failed to fetch". */
export const failureText = (err) => (lostAnswer(err) ? UNREACHABLE_DETAIL : String((err && err.message) || 'Unknown error'));

/** `what` completes "Could not …" ("archive the selected runs"); `err` an Error, a string reason, or anything else.
 *  `lost` is the whole title when no answer came ("The runs may not have been archived"): "Could not" would claim that
 *  nothing happened. `next` replaces the next step after a refusal, `lostNext` the one after a lost answer. */
export function actionError(what, err, { lost = 'No answer from Worca', next = '', lostNext = '' } = {}) {
  if (lostAnswer(err)) return { tone: 'err', title: lost, detail: lostNext ? `${UNREACHABLE}. ${lostNext}` : UNREACHABLE_DETAIL };
  const title = `Could not ${what}`;
  if (isNetwork(err)) return { tone: 'err', title, detail: UNREACHABLE_READ };
  const msg = String((err && err.message) || err || '').trim().replace(/\.+$/, '');
  const status = err && typeof err === 'object' ? err.status : undefined;
  return { tone: 'err', title, detail: `${msg || 'Unknown error'}. ${next || NEXT[status] || 'Nothing was changed; try again.'}` };
}
