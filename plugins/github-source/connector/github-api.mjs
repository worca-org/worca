// plugins/github-source/connector/github-api.mjs
// Minimal GitHub REST v3 fetch wrapper. No octokit, no GraphQL, no webhooks
// (YAGNI). Every request goes through ghFetch so auth headers + error mapping
// live in exactly one place. Errors carry a `kind` the shim child forwards
// verbatim into the protocol frame: auth | rate-limit | network | plugin.

const API = 'https://api.github.com';
const TIMEOUT_MS = 20_000;

function headers(token, extra = {}) {
  return {
    accept: 'application/vnd.github+json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    'user-agent': 'worca-cc-github-source',
    'x-github-api-version': '2022-11-28',
    ...extra,
  };
}

function err(kind, message) {
  return Object.assign(new Error(message), { kind });
}

const urlOf = (path) => (path.startsWith('http') ? path : API + path);
/** The token goes only to the API's own origin: an asset URL or a redirect hop never sees it. */
const isApi = (url) => { try { return new URL(url).origin === API; } catch { return false; } };

/**
 * Perform one GitHub API request.
 * @param {{fetch: Function, token: string, timeoutMs?: number}} gh injected fetch (tests pass a fake) + token + timeout (default 20 s)
 * @param {string} path e.g. '/repos/o/r/issues?state=open' (an absolute URL passes through, with the token only on api.github.com)
 * @param {{method?: string, body?: object, headers?: object}} [init]
 * @returns {Promise<{status: number, headers: {get: Function}, json: any}>}
 *   304 returns { status: 304, json: null } — the caller serves its cache.
 */
export async function ghFetch(gh, path, init = {}) {
  const url = urlOf(path);
  // Read the token OUTSIDE the try: it may be a lazy getter that shells out to
  // the gh CLI and throws kind:'auth'. Inside, the catch below would relabel
  // that as 'network' ("GitHub unreachable") and hide the real cause.
  const token = isApi(url) ? gh.token : null;
  let res;
  try {
    res = await gh.fetch(url, {
      method: init.method || 'GET',
      headers: headers(token, init.headers),
      signal: AbortSignal.timeout(gh.timeoutMs ?? TIMEOUT_MS),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch (e) {
    throw err('network', `GitHub unreachable: ${e?.message || e}`);
  }
  if (res.status === 304) return { status: 304, headers: res.headers, json: null };
  if (res.status === 401) throw err('auth', 'GitHub token invalid or expired');
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = res.headers.get('x-ratelimit-reset');
    throw err('rate-limit', `GitHub rate limit exhausted${reset ? ` (resets at epoch ${reset})` : ''}`);
  }
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* body is optional */ }
    const detail = body?.message || '';
    const retryAfter = res.headers.get('retry-after');
    if (res.status === 429 || (res.status === 403 && (retryAfter || /secondary rate limit/i.test(detail)))) {
      throw err('rate-limit', `GitHub rate limit hit${retryAfter ? ` (retry after ${retryAfter}s)` : ''}${detail ? `: ${detail}` : ''}`);
    }
    const extra = res.status === 403
      ? { accepted: res.headers.get('x-accepted-github-permissions'), scopes: res.headers.get('x-accepted-oauth-scopes') }
      : res.status === 422 ? { errors: body?.errors ?? [] } : {};
    throw Object.assign(
      err('plugin', `GitHub API ${res.status}${detail ? `: ${detail}` : ''} (${init.method || 'GET'} ${url})`),
      // detail: GitHub's own message alone, for a Ticket updates line (index.mjs githubSaid)
      { status: res.status, detail, ...extra },
    );
  }
  return { status: res.status, headers: res.headers, json: await res.json() };
}

/**
 * A download: the raw Response, redirects NOT followed (the caller checks each hop's host and asks again). The timeout covers
 * only the wait for the headers; the body is bounded by the caller. The token goes only to api.github.com.
 * @param {{fetch: Function, token: string, timeoutMs?: number}} gh
 * @param {string} path a path on the API or an absolute URL
 * @param {{headers?: object}} [init]
 * @returns {Promise<Response>}
 */
export async function ghFetchRaw(gh, path, { headers: extra = {} } = {}) {
  const url = urlOf(path);
  const token = isApi(url) ? gh.token : null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), gh.timeoutMs ?? TIMEOUT_MS);
  try {
    return await gh.fetch(url, { method: 'GET', redirect: 'manual', headers: headers(token, extra), signal: ctl.signal });
  } catch (e) {
    throw err('network', `GitHub unreachable: ${e?.message || e}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The settable export fields (plan v5 D8): Worca's id, the field's name and its noun in a sentence, by GitHub's own field name. */
export const SETTABLE = Object.freeze({
  labels: Object.freeze({ id: 'gh-labels', name: 'Labels', noun: 'label' }),
  assignees: Object.freeze({ id: 'gh-assignees', name: 'Assignees', noun: 'assignee' }),
  milestone: Object.freeze({ id: 'gh-milestone', name: 'Milestone', noun: 'milestone' }),
  type: Object.freeze({ id: 'gh-type', name: 'Issue type', noun: 'issue type' }),
});

const REFUSED_BY_CODE = Object.freeze({
  invalid: (noun) => `GitHub does not accept this ${noun}.`,
  missing: (noun) => `This ${noun} no longer exists in the repository.`,
  missing_field: (noun) => `GitHub needs a value for ${noun}.`,
  already_exists: (noun) => `GitHub already has this ${noun}.`,
});

/**
 * GitHub's 422 `errors[]` as refusals Worca can show against a field.
 * @param {Array<object|string>} errors `errors` of the thrown ghFetch error
 * @param {string} [detail] GitHub's own message, used when `errors` is empty
 * @returns {{refusals: Array<{id: string|null, name: string, message: string}>, bodyTooLong: boolean}}
 */
export function refusalsOf422(errors, detail) {
  const refusals = [];
  let bodyTooLong = false;
  for (const e of Array.isArray(errors) ? errors : []) {
    if (typeof e === 'string') { refusals.push({ id: null, name: 'Issue', message: e }); continue; }
    if (e?.field === 'body') { bodyTooLong = true; continue; }
    const known = SETTABLE[e?.field];
    const id = known ? known.id : e?.field === 'title' ? 'title' : null;
    const name = known ? known.name : e?.field === 'title' ? 'Title' : 'Issue';
    const noun = known ? known.noun : name.toLowerCase();
    refusals.push({ id, name, message: String(e?.message || '').trim() || (REFUSED_BY_CODE[e?.code] || (() => `GitHub refused this ${noun}.`))(noun) });
  }
  if (!refusals.length && !bodyTooLong) refusals.push({ id: null, name: 'Issue', message: String(detail || '').trim() || 'GitHub refused this issue.' });
  return { refusals, bodyTooLong };
}
