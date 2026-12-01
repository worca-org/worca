// test/helpers/fake-github-issues.mjs — a fake GitHub Issues REST API for github-source's Ticket updates
// (plans/ticket-updates-pr2-plan.md): in memory, every request recorded. The connector's host (https://api.github.com) is fixed
// and it takes an injected `fetch`, so the fake is that fetch: it answers real `Response` objects and opens no port. Not
// test/helpers/fake-github.mjs, which serves git data for the git-free transports. Never a real GitHub.

/**
 * @param {{token?:string, repos?:Array<{full_name:string, name?:string}>,
 *   issues?:Array<{repo:string, number:number, state:'open'|'closed', state_reason?:string|null}>,
 *   refusePatch?:{status:number, body:any, headers?:object}|null,
 *   files?:(url:URL, init:object)=>Response|null, searchLimited?:boolean}} o
 * An issue may also carry (Requirements import): title, body, created_at, updated_at, pull_request:true, type:{id,name} and
 * thread:[{id, login, type?, body, created_at}] (its comments, which `comments` counts). `files` answers any request to a host
 * other than api.github.com (the file hosts), whose requests are kept in `fileRequests` with their headers.
 */
export function fakeGithubIssues(o = {}) {
  const opt = { token: 'tok', repos: [{ full_name: 'Acme/API' }, { full_name: 'Acme/Web' }], issues: [], refusePatch: null, files: null, searchLimited: false, ...o };
  // GitHub reads owner/repo case-insensitively in a URL and answers its canonical name
  const keyOf = (repo, number) => `${String(repo).toLowerCase()}#${number}`;
  const issues = new Map(opt.issues.map((i) => [keyOf(i.repo, i.number), { state_reason: null, ...i, comments: [] }]));
  const requests = [];
  const fileRequests = [];
  const answer = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json', ...headers } });
  const view = (i) => ({ number: i.number, title: i.title ?? `Issue ${i.number}`, body: i.body ?? '', state: i.state, state_reason: i.state_reason,
    html_url: `https://github.com/${i.repo}/issues/${i.number}`, repository_url: `https://api.github.com/repos/${i.repo}`,
    labels: [], assignee: null, comments: (i.thread || []).length, created_at: i.created_at ?? '2026-09-01T00:00:00Z', updated_at: i.updated_at ?? '2026-10-01T00:00:00Z',
    ...(i.pull_request ? { pull_request: { url: 'x' } } : {}), ...(i.type ? { type: i.type } : {}) });
  const commentView = (c) => ({ id: c.id, body: c.body, created_at: c.created_at ?? '2026-09-02T00:00:00Z', user: { login: c.login ?? 'ann', type: c.type ?? 'User' } });
  /** GitHub's issue search over the fake's issues: is:open, is:issue, repo: qualifiers (OR) and plain words (all must be in the title or body). */
  function search(u) {
    const tokens = String(u.searchParams.get('q') || '').split(/\s+/).filter(Boolean);
    const repos = tokens.filter((t) => t.startsWith('repo:')).map((t) => t.slice(5).toLowerCase());
    const words = tokens.filter((t) => !t.includes(':')).map((t) => t.toLowerCase());
    const hits = [...issues.values()].filter((i) => (!tokens.includes('is:open') || i.state === 'open') && (!tokens.includes('is:issue') || !i.pull_request)
      && (!repos.length || repos.includes(i.repo.toLowerCase())) && words.every((w) => `${i.title ?? `Issue ${i.number}`} ${i.body ?? ''}`.toLowerCase().includes(w)))
      .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')) || b.number - a.number);
    const per = Number(u.searchParams.get('per_page')) || 30;
    const page = Number(u.searchParams.get('page')) || 1;
    return { total_count: hits.length, items: hits.slice((page - 1) * per, page * per).map(view) };
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    if (u.hostname !== 'api.github.com') {   // a file host: never the API's token
      fileRequests.push({ url: u.href, method: (init.method || 'GET').toUpperCase(), headers: Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])),
        redirect: init.redirect });
      return (opt.files && opt.files(u, init)) || answer(404, { message: 'Not Found' });
    }
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (headers.authorization !== `Bearer ${opt.token}`) return answer(401, { message: 'Bad credentials' });
    if (method === 'GET' && u.pathname === '/search/issues') {
      if (opt.searchLimited) return answer(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1' });
      return answer(200, search(u));
    }
    if (method === 'GET' && u.pathname === '/user/repos') {
      const per = Number(u.searchParams.get('per_page')) || 30;
      const page = Number(u.searchParams.get('page')) || 1;
      return answer(200, opt.repos.slice((page - 1) * per, page * per).map((r) => ({ full_name: r.full_name, name: r.name ?? r.full_name.split('/')[1] })));
    }
    const m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)(\/comments)?$/.exec(u.pathname);
    const i = m && issues.get(keyOf(`${m[1]}/${m[2]}`, m[3]));
    if (!i) return answer(404, { message: 'Not Found' });
    if (m[4]) {
      if (method === 'POST') { i.comments.push(body.body); return answer(201, { id: i.comments.length, body: body.body }); }
      const per = Number(u.searchParams.get('per_page')) || 30;
      const page = Number(u.searchParams.get('page')) || 1;
      return answer(200, (i.thread || []).slice((page - 1) * per, page * per).map(commentView));
    }
    if (method === 'PATCH') {
      if (opt.refusePatch) return answer(opt.refusePatch.status, opt.refusePatch.body, opt.refusePatch.headers);
      i.state = body.state || i.state;
      i.state_reason = i.state === 'open' ? 'reopened' : (body.state_reason ?? 'completed');
      return answer(200, view(i));
    }
    return answer(200, view(i));
  }
  return { fetch: fetchImpl, issues, requests, fileRequests, issue: (repo, number) => issues.get(keyOf(repo, number)) };
}
