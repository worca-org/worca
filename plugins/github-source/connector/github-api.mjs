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

export async function ghFetch(gh, path, init = {}) {
  const url = path.startsWith('http') ? path : API + path;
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
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = res.headers.get('x-ratelimit-reset');
    throw err('rate-limit', `GitHub rate limit exhausted${reset ? ` (resets at epoch ${reset})` : ''}`);
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.message || ''; } catch {}
    throw Object.assign(
      err('plugin', `GitHub API ${res.status}${detail ? `: ${detail}` : ''} (${init.method || 'GET'} ${url})`),
      { status: res.status, detail },
    );
  }
  return { status: res.status, headers: res.headers, json: await res.json() };
}
