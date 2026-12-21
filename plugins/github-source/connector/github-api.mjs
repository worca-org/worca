// plugins/github-source/connector/github-api.mjs
// Minimal GitHub REST v3 fetch wrapper. No octokit, no GraphQL, no webhooks
// (YAGNI). Every request goes through ghFetch so auth headers + error mapping
// live in exactly one place. Errors carry a `kind` the shim child forwards
// verbatim into the protocol frame: auth | rate-limit | network | plugin.

const API = 'https://api.github.com';

function headers(token, extra = {}) {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': 'worca-cc-github-source',
    'x-github-api-version': '2022-11-28',
    ...extra,
  };
}

function err(kind, message) {
  return Object.assign(new Error(message), { kind });
}

/** What to say when a refusal is a rate limit, else null. GitHub's primary limit leaves no requests; its secondary ones are a
 *  429, or a 403 with a `retry-after` or words that say so. */
function rateLimitMessage(res, detail) {
  const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
  const after = res.headers.get('retry-after');
  const limited = res.status === 429
    || (res.status === 403 && (exhausted || after !== null || /rate limit|abuse detection/i.test(detail)));
  if (!limited) return null;
  if (exhausted) {
    const reset = res.headers.get('x-ratelimit-reset');
    return `GitHub rate limit exhausted${reset ? ` (resets at epoch ${reset})` : ''}`;
  }
  // the header is GitHub's text: only a plain number of seconds is repeated
  return /^\d+$/.test(after || '') ? `GitHub rate limit reached (retry after ${after}s)`
    : 'GitHub rate limit reached: wait a few minutes and try again';
}

/**
 * Perform one GitHub API request.
 * @param {{fetch: Function, token: string}} gh injected fetch (tests pass a fake) + token
 * @param {string} path e.g. '/repos/o/r/issues?state=open' (absolute URLs pass through)
 * @param {{method?: string, body?: object, headers?: object}} [init]
 * @returns {Promise<{status: number, headers: {get: Function}, json: any}>}
 *   304 returns { status: 304, json: null } — the caller serves its cache.
 */
export async function ghFetch(gh, path, init = {}) {
  const url = path.startsWith('http') ? path : API + path;
  // Read the token OUTSIDE the try: it may be a lazy getter that shells out to
  // the gh CLI and throws kind:'auth'. Inside, the catch below would relabel
  // that as 'network' ("GitHub unreachable") and hide the real cause.
  const token = gh.token;
  let res;
  try {
    res = await gh.fetch(url, {
      method: init.method || 'GET',
      headers: headers(token, init.headers),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch (e) {
    throw err('network', `GitHub unreachable: ${e?.message || e}`);
  }
  if (res.status === 304) return { status: 304, headers: res.headers, json: null };
  if (res.status === 401) throw err('auth', 'GitHub token invalid or expired');
  if (!res.ok) {
    let detail = '';
    try { detail = String((await res.json())?.message || ''); } catch { /* body is optional */ }
    // detail: GitHub's own message alone, for a Ticket updates line (index.mjs githubSaid)
    const about = { status: res.status, detail };
    const limit = rateLimitMessage(res, detail);
    if (limit) throw Object.assign(err('rate-limit', limit), about);
    throw Object.assign(
      err('plugin', `GitHub API ${res.status}${detail ? `: ${detail}` : ''} (${init.method || 'GET'} ${url})`),
      about,
    );
  }
  return { status: res.status, headers: res.headers, json: await res.json() };
}
