const UNREACHABLE = "Worca's server could not be reached";
export const UNREACHABLE_DETAIL = `${UNREACHABLE}. Once the connection is back, check what was changed before you try again.`;
export const UNREACHABLE_READ = `${UNREACHABLE}. Try again once the connection is back.`;
const NEXT = {
  404: 'Reload the list to see what is there now.',
  409: 'Reload the list, then try again.',
  403: 'Ask an admin for access.',
};

export function httpError(res, body = {}) {
  const e = new Error((body && body.error) || `The server answered ${res.status}.`);
  e.status = res.status;
  e.code = body ? body.code : undefined;
  e.data = body;
  return e;
}

export const bareReason = (text) => (text === UNREACHABLE_DETAIL || text === UNREACHABLE_READ ? UNREACHABLE : String(text ?? '').replace(/\.$/, ''));

const isNetwork = (err) => !(err && err.status > 0) && (err instanceof TypeError || (err && err.status === 0)
  || /failed to fetch|networkerror|load failed|network request failed/i.test(String(err && err.message)));

export const lostAnswer = (why) => (why && typeof why === 'object'
  ? why.message === UNREACHABLE_DETAIL || (Boolean(isNetwork(why)) && why.message !== UNREACHABLE_READ)
  : why === 0 || why === UNREACHABLE_DETAIL);

export const failedTitle = (why, refused = 'Not saved', lost = 'It may not have been saved') => (lostAnswer(why) ? lost : refused);

export const failureText = (err) => (lostAnswer(err) ? UNREACHABLE_DETAIL : String((err && err.message) || 'Unknown error'));

export function actionError(what, err, { lost = 'No answer from Worca', next = '', lostNext = '' } = {}) {
  if (lostAnswer(err)) return { tone: 'err', title: lost, detail: lostNext ? `${UNREACHABLE}. ${lostNext}` : UNREACHABLE_DETAIL };
  const title = `Could not ${what}`;
  if (isNetwork(err)) return { tone: 'err', title, detail: UNREACHABLE_READ };
  if (err?.code === 'GONE_STEP') return { tone: 'err', title, detail: err.message };
  const msg = String((err && err.message) || err || '').trim().replace(/\.+$/, '');
  const status = err && typeof err === 'object' ? err.status : undefined;
  return { tone: 'err', title, detail: `${msg || 'Unknown error'}. ${next || NEXT[status] || 'Nothing was changed; try again.'}` };
}
