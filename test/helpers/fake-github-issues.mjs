// test/helpers/fake-github-issues.mjs — a fake GitHub Issues REST API for github-source's Ticket updates
// (plans/ticket-updates-pr2-plan.md) and its export (plan v5 §3.3): in memory, every request recorded. The connector's host
// (https://api.github.com) is fixed and it takes an injected `fetch`, so the fake is that fetch: it answers real `Response`
// objects and opens no port. Not test/helpers/fake-github.mjs, which serves git data for the git-free transports. Never a real GitHub.
//
// State a test can read and change between two calls: `issues`, `labels(repo)`, `assignees(repo)`, `milestones(repo)`,
// `issueTypes` (owner -> names; an owner without an entry answers 404), `script` (answers made up in advance) and `noPush`.

const MAX_BODY = 65536;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * @param {{token?:string, repos?:Array<{full_name:string, name?:string}>,
 *   issues?:Array<{repo:string, number:number, state:'open'|'closed', state_reason?:string|null, title?:string, body?:string,
 *     labels?:string[], assignees?:string[], milestone?:number|null, type?:string|null, body_html?:string, comments?:string[]}>,
 *   refusePatch?:{status:number, body:any, headers?:object}|null,
 *   labels?:string[], assignees?:string[], milestones?:Array<{number:number, title:string, state?:'open'|'closed'}>,
 *   issueTypes?:Record<string, Array<string|{name:string, is_enabled?:boolean}>>, noPush?:boolean,
 *   script?:Array<{method?:string, path:RegExp|string, status:number, body?:any, headers?:object, once?:boolean}>,
 *   assets?:Record<string, {status:number, location?:string, body?:string, headers?:object}>}} o
 *   `labels`, `assignees` and `milestones` seed every repository; `noPush` makes a write succeed but drop labels, assignees and milestone.
 */
export function fakeGithubIssues(o = {}) {
  const opt = { token: 'tok', repos: [{ full_name: 'Acme/API' }, { full_name: 'Acme/Web' }], issues: [], refusePatch: null,
    labels: [], assignees: [], milestones: [], issueTypes: {}, noPush: false, script: [], assets: {}, ...o };
  // GitHub reads owner/repo case-insensitively in a URL and answers its canonical name
  const keyOf = (repo, number) => `${String(repo).toLowerCase()}#${number}`;
  const issues = new Map(opt.issues.map((i) => [keyOf(i.repo, i.number), blank(i)]));
  const repoStates = new Map();
  const requests = [];
  const answer = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body),
    { status, headers: { 'content-type': 'application/json', ...headers } });
  const canonical = (slug) => opt.repos.find((r) => r.full_name.toLowerCase() === String(slug).toLowerCase())?.full_name || null;
  const state = (slug) => {
    const k = String(slug).toLowerCase();
    if (!repoStates.has(k)) {
      repoStates.set(k, { labels: [...opt.labels], assignees: [...opt.assignees],
        milestones: opt.milestones.map((m) => ({ state: 'open', ...m })), next: 1 + Math.max(0, ...opt.issues.filter((i) => String(i.repo).toLowerCase() === k).map((i) => i.number)) });
    }
    return repoStates.get(k);
  };

  function blank(i) {
    return { state_reason: null, title: `Issue ${i.number}`, body: '', labels: [], assignees: [], milestone: null, type: null,
      created_at: '2026-10-01T00:00:00Z', ...i, comments: [...(i.comments || [])] };
  }
  const view = (i, full) => {
    const ms = i.milestone == null ? null : state(i.repo).milestones.find((m) => m.number === i.milestone) || null;
    return { number: i.number, title: i.title, body: i.body, state: i.state, state_reason: i.state_reason,
      html_url: `https://github.com/${i.repo}/issues/${i.number}`, repository_url: `https://api.github.com/repos/${i.repo}`,
      labels: i.labels.map((name) => ({ name })), assignee: i.assignees[0] ? { login: i.assignees[0] } : null,
      assignees: i.assignees.map((login) => ({ login })), milestone: ms && { number: ms.number, title: ms.title, state: ms.state },
      type: i.type ? { id: 1000 + i.type.length, name: i.type } : null, comments: i.comments.length,
      created_at: i.created_at, updated_at: '2026-10-01T00:00:00Z', ...(full ? { body_html: i.body_html ?? `<p>${esc(i.body)}</p>` } : {}) };
  };
  const invalid = (field, code = 'invalid', message) => ({ resource: 'Issue', field, code, ...(message ? { message } : {}) });
  const unprocessable = (errors) => answer(422, { message: 'Validation Failed', errors });
  const tooLong = (b) => (typeof b === 'string' && b.length > MAX_BODY ? invalid('body', 'custom', `body is too long (maximum is ${MAX_BODY} characters)`) : null);

  /** Apply the writable fields of a POST/PATCH body to `i`; the errors GitHub would answer with, or []. */
  function apply(i, b) {
    const st = state(i.repo);
    const errors = [];
    if ('title' in b && !String(b.title ?? '').trim()) errors.push(invalid('title', 'missing_field'));
    const long = tooLong(b.body);
    if (long) errors.push(long);
    if (Array.isArray(b.labels) && !opt.noPush) {
      for (const name of b.labels) if (!st.labels.some((l) => l.toLowerCase() === String(name).toLowerCase())) st.labels.push(name); // GitHub creates it
    }
    if (b.milestone != null && !opt.noPush && !st.milestones.some((m) => m.number === b.milestone)) errors.push(invalid('milestone'));
    if (b.type != null) {
      const types = (opt.issueTypes[i.repo.split('/')[0].toLowerCase()] || []).map((t) => (typeof t === 'string' ? t : t.name));
      if (!types.includes(b.type)) errors.push(invalid('type'));
    }
    if (errors.length) return errors;
    if (typeof b.title === 'string') i.title = b.title;
    if (typeof b.body === 'string') i.body = b.body;
    if (!opt.noPush) {
      if (Array.isArray(b.labels)) i.labels = [...b.labels];
      if (Array.isArray(b.assignees)) i.assignees = b.assignees.filter((a) => st.assignees.includes(a)); // GitHub drops a user it cannot assign
      if ('milestone' in b) i.milestone = b.milestone;
    }
    if ('type' in b) i.type = b.type;
    return [];
  }

  const page = (list, u) => {
    const per = Math.min(100, Number(u.searchParams.get('per_page')) || 30);
    const n = Math.max(1, Number(u.searchParams.get('page')) || 1);
    return list.slice((n - 1) * per, n * per);
  };

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url: u.origin + u.pathname, path: u.pathname, query: Object.fromEntries(u.searchParams), body, headers });
    const asset = opt.assets[u.origin + u.pathname];
    if (asset) {
      const h = { ...(asset.location ? { location: asset.location } : {}), ...(asset.headers || {}) };
      return new Response(asset.status >= 300 && asset.status < 400 ? null : (asset.body ?? ''), { status: asset.status, headers: h });
    }
    if (u.origin !== 'https://api.github.com') return answer(404, { message: 'Not Found' });
    if (headers.authorization !== `Bearer ${opt.token}`) return answer(401, { message: 'Bad credentials' });
    const scripted = opt.script.findIndex((s) => (!s.method || s.method.toUpperCase() === method)
      && (s.path instanceof RegExp ? s.path.test(u.pathname) : s.path === u.pathname));
    if (scripted >= 0) {
      const s = opt.script[scripted];
      if (s.once) opt.script.splice(scripted, 1);
      return answer(s.status, s.body, s.headers);
    }
    if (method === 'GET' && u.pathname === '/user/repos') {
      return answer(200, opt.repos.map((r) => ({ full_name: r.full_name, name: r.name ?? r.full_name.split('/')[1] })));
    }
    if (method === 'GET' && u.pathname === '/search/issues') {
      const q = u.searchParams.get('q') || '';
      const repo = /repo:(\S+)/.exec(q)?.[1];
      const words = q.replace(/repo:\S+|is:\S+/g, '').trim().toLowerCase();
      const hits = [...issues.values()].filter((i) => (!repo || i.repo.toLowerCase() === repo.toLowerCase())
        && (!words || `${i.title} ${i.body}`.toLowerCase().includes(words))).sort((a, b) => b.number - a.number);
      return answer(200, { total_count: hits.length, items: page(hits, u).map((i) => view(i, false)) });
    }
    let m = /^\/orgs\/([^/]+)\/issue-types$/.exec(u.pathname);
    if (m && method === 'GET') {
      const types = opt.issueTypes[m[1].toLowerCase()];
      return types ? answer(200, types.map((t, n) => ({ id: n + 1, is_enabled: true, ...(typeof t === 'string' ? { name: t } : t) }))) : answer(404, { message: 'Not Found' });
    }
    m = /^\/repos\/([^/]+)\/([^/]+)(?:\/(labels|assignees|milestones|issues))?$/.exec(u.pathname);
    if (m) {
      const slug = `${m[1]}/${m[2]}`;
      const full = canonical(slug);
      if (!full) return answer(404, { message: 'Not Found' });
      const st = state(slug);
      if (!m[3] && method === 'GET') return answer(200, { full_name: full, name: full.split('/')[1] });
      if (m[3] === 'labels' && method === 'GET') return answer(200, page(st.labels.map((name) => ({ name })), u));
      if (m[3] === 'assignees' && method === 'GET') return answer(200, page(st.assignees.map((login) => ({ login })), u));
      if (m[3] === 'milestones' && method === 'GET') {
        const want = u.searchParams.get('state') || 'open';
        return answer(200, page(st.milestones.filter((x) => want === 'all' || x.state === want), u));
      }
      if (m[3] === 'issues' && method === 'GET') {
        const want = u.searchParams.get('state') || 'open';
        const mine = [...issues.values()].filter((i) => i.repo.toLowerCase() === slug.toLowerCase() && (want === 'all' || i.state === want))
          .sort((a, b) => b.number - a.number);
        return answer(200, page(mine, u).map((i) => view(i, headers.accept?.includes('full+json'))));
      }
      if (m[3] === 'issues' && method === 'POST') {
        const i = blank({ repo: full, number: st.next, state: 'open', title: body.title ?? '' });
        const errors = apply(i, body);
        if (errors.length) return unprocessable(errors);
        st.next += 1;
        issues.set(keyOf(full, i.number), i);
        return answer(201, view(i, false));
      }
    }
    m = /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)(\/comments)?$/.exec(u.pathname);
    const i = m && issues.get(keyOf(`${m[1]}/${m[2]}`, m[3]));
    if (!i) return answer(404, { message: 'Not Found' });
    if (m[4]) {
      if (method === 'POST') {
        if (tooLong(body.body)) return unprocessable([tooLong(body.body)]);
        i.comments.push(body.body);
        return answer(201, { id: i.comments.length, body: body.body });
      }
      return answer(200, page(i.comments.map((text, n) => ({ id: n + 1, body: text, body_html: `<p>${esc(text)}</p>`, user: { login: 'someone', type: 'User' }, created_at: i.created_at })), u));
    }
    if (method === 'PATCH') {
      if (opt.refusePatch) return answer(opt.refusePatch.status, opt.refusePatch.body, opt.refusePatch.headers);
      const errors = apply(i, body);
      if (errors.length) return unprocessable(errors);
      if (body.state) {
        i.state = body.state;
        i.state_reason = i.state === 'open' ? 'reopened' : (body.state_reason ?? 'completed');
      }
      return answer(200, view(i, false));
    }
    return answer(200, view(i, headers.accept?.includes('full+json')));
  }
  return { fetch: fetchImpl, issues, requests, issue: (repo, number) => issues.get(keyOf(repo, number)),
    labels: (repo) => state(repo).labels, assignees: (repo) => state(repo).assignees, milestones: (repo) => state(repo).milestones,
    issueTypes: opt.issueTypes, script: opt.script, set noPush(v) { opt.noPush = !!v; } };
}
