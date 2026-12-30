const MAX_PAGES = 20;
const MAX_ISSUE_PAGES = 10;
const MAX_FILE_BYTES = 1024 * 1024;
const PAGE_SIZE = 100;
const MAX_ITEMS = 1000;
const THREAD_PAGE = 50;
const COMMENT_PAGE = 100;
const SLUG = /^[a-z0-9-]{1,100}$/;
const CLASSIFIERS = ['RESOLVED', 'OUTDATED'];

export class GithubError extends Error {
  constructor(message, { status = null, what = '', over = false } = {}) {
    super(message);
    this.name = 'GithubError';
    this.status = status;
    this.what = what;
    this.over = over;
  }
}

export function ownLogin({ appSlug } = {}) {
  if (appSlug === undefined || appSlug === null || appSlug === '') return 'github-actions[bot]';
  if (!SLUG.test(String(appSlug))) throw new Error('the app slug is not a valid name');
  return `${appSlug}[bot]`;
}

const COMMENT_FIELDS = `databaseId id body createdAt isMinimized authorAssociation author { login __typename }`;
const REVIEW_FIELDS = ' pullRequestReview { databaseId }';
const threadsQuery = (fields) => `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:${THREAD_PAGE},after:$after){pageInfo{hasNextPage endCursor}nodes{id isResolved path line originalLine comments(first:${COMMENT_PAGE}){pageInfo{hasNextPage endCursor}nodes{${fields}}}}}}}}`;
const moreQuery = (fields) => `query($id:ID!,$after:String){node(id:$id){... on PullRequestReviewThread{comments(first:${COMMENT_PAGE},after:$after){pageInfo{hasNextPage endCursor}nodes{${fields}}}}}}`;
const EDITS = `query($ids:[ID!]!){nodes(ids:$ids){... on IssueComment{databaseId lastEditedAt}}}`;
const MINIMIZE = 'mutation($id:ID!,$classifier:ReportedContentClassifiers!){minimizeComment(input:{subjectId:$id,classifier:$classifier}){minimizedComment{isMinimized}}}';

function commentWithRestLogin(c, withReview) {
  const login = String(c?.author?.login ?? 'ghost');
  const bot = c?.author?.__typename === 'Bot';
  return {
    id: c.databaseId, nodeId: c.id, body: String(c.body ?? ''),
    user: { login: bot && !login.endsWith('[bot]') ? `${login}[bot]` : login, type: bot ? 'Bot' : 'User' },
    author_association: c.authorAssociation ?? 'NONE', created_at: c.createdAt, isMinimized: Boolean(c.isMinimized),
    ...(withReview ? { review_id: c.pullRequestReview?.databaseId ?? null } : {}),
  };
}

export function githubClient({ fetch, apiUrl = 'https://api.github.com', graphqlUrl, token, timeoutMs = 30000 }) {
  const prefix = String(apiUrl).replace(/\/+$/, '');
  const root = new URL(prefix);
  const gql = graphqlUrl || (root.hostname === 'api.github.com' ? 'https://api.github.com/graphql' : `${prefix.replace(/\/v3$/, '')}/graphql`);
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

  const send = async (url, init, what) => {
    let res;
    try { res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) }); } catch {
      throw new GithubError(`${what} failed`, { what });
    }
    return res;
  };
  const jsonOf = async (res, what, { allow = [] } = {}) => {
    if (res.status < 200 || res.status > 299) {
      if (allow.includes(res.status)) return null;
      throw new GithubError(`HTTP ${res.status} ${what}`, { status: res.status, what });
    }
    try { return await res.json(); } catch { throw new GithubError(`the answer to ${what} was not JSON`, { status: res.status, what }); }
  };
  const rest = async (method, path, what, { body, allow } = {}) => {
    const res = await send(`${prefix}${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) }, what);
    return jsonOf(res, what, { allow });
  };
  const graphql = async (query, variables, what) => {
    const res = await send(gql, { method: 'POST', body: JSON.stringify({ query, variables }), headers: { 'Content-Type': 'application/json' } }, what);
    const json = await jsonOf(res, what);
    if (!json || typeof json !== 'object') throw new GithubError(`the answer to ${what} was not JSON`, { what });
    if (Array.isArray(json.errors) && json.errors.length) throw new GithubError(`GraphQL error ${what}`, { what });
    return json.data;
  };
  const splitRepo = (repo) => {
    const [owner, name] = String(repo).split('/');
    return { owner, name };
  };

  const listPaged = async (path, what, { key } = {}) => {
    let url = `${prefix}${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}`;
    const items = [];
    for (let page = 0; ; page++) {
      const res = await send(url, { method: 'GET' }, what);
      const json = await jsonOf(res, what);
      const list = key ? json?.[key] : json;
      if (!Array.isArray(list)) throw new GithubError(`the answer to ${what} was not a list`, { what });
      items.push(...list);
      const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers?.get?.('link') ?? '')?.[1];
      if (items.length > MAX_ITEMS) return { items: items.slice(0, MAX_ITEMS), over: true };
      if (!next) return { items, over: false };
      if (page + 1 >= MAX_ISSUE_PAGES) return { items, over: true };
      if (new URL(next).origin !== root.origin) throw new GithubError(`a next page of ${what} left the API`, { what });
      url = next;
    }
  };
  const nameOf = (name) => encodeURIComponent(String(name));

  return {
    pullRequest: ({ repo, number }) => rest('GET', `/repos/${repo}/pulls/${number}`, 'reading the pull request'),
    async openPullsForHead({ repo, owner, branch }) {
      const list = await rest('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=100`, 'looking up the pull request');
      return Array.isArray(list) ? list : [];
    },
    async reviewThreads({ repo, number, withReviewIds = false }) {
      const what = 'reading the review threads';
      const { owner, name } = splitRepo(repo);
      const fields = withReviewIds ? `${COMMENT_FIELDS}${REVIEW_FIELDS}` : COMMENT_FIELDS;
      const threads = [];
      let after = null;
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new GithubError(`more than ${MAX_PAGES} pages ${what}`, { what });
        const data = await graphql(threadsQuery(fields), { owner, name, number, after }, what);
        const conn = data?.repository?.pullRequest?.reviewThreads;
        if (!conn || !Array.isArray(conn.nodes)) throw new GithubError(`the answer to ${what} had no threads`, { what });
        for (const t of conn.nodes) {
          const comments = [...(t.comments?.nodes ?? [])];
          let cursor = t.comments?.pageInfo?.hasNextPage ? t.comments.pageInfo.endCursor : null;
          for (let more = 0; cursor; more++) {
            if (more >= MAX_PAGES) throw new GithubError(`more than ${MAX_PAGES} pages of comments ${what}`, { what });
            const d = await graphql(moreQuery(fields), { id: t.id, after: cursor }, what);
            const c = d?.node?.comments;
            if (!c || !Array.isArray(c.nodes)) throw new GithubError(`the answer to ${what} had no comments`, { what });
            comments.push(...c.nodes);
            cursor = c.pageInfo?.hasNextPage ? c.pageInfo.endCursor : null;
          }
          const mapped = comments.map((c) => commentWithRestLogin(c, withReviewIds));
          threads.push({ nodeId: t.id, id: mapped[0]?.id, isResolved: Boolean(t.isResolved), path: t.path ?? null, line: t.line ?? t.originalLine ?? null, comments: mapped });
        }
        if (!conn.pageInfo?.hasNextPage) break;
        after = conn.pageInfo.endCursor;
      }
      return threads.filter((t) => t.comments.length > 0);
    },
    async permission({ repo, login }) {
      const what = 'reading a permission';
      const res = await send(`${prefix}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { method: 'GET' }, what);
      const json = await jsonOf(res, what, { allow: [404] });
      const level = String(json?.permission ?? '');
      return ['admin', 'write', 'read'].includes(level) ? level : '';
    },
    async reply({ repo, number, rootId, body }) {
      const json = await rest('POST', `/repos/${repo}/pulls/${number}/comments/${rootId}/replies`, 'posting a reply', { body: { body } });
      return { id: json?.id ?? null };
    },
    async collapse({ nodeId, classifier }) {
      if (!CLASSIFIERS.includes(classifier)) throw new GithubError('the collapse classifier must be RESOLVED or OUTDATED', { what: 'collapsing a comment' });
      const data = await graphql(MINIMIZE, { id: nodeId, classifier }, 'collapsing a comment');
      return { isMinimized: Boolean(data?.minimizeComment?.minimizedComment?.isMinimized) };
    },
    async issueComments({ repo, number }) {
      const what = 'reading the pull request comments';
      let url = `${prefix}/repos/${repo}/issues/${number}/comments?per_page=100`;
      const items = [];
      for (let page = 0; ; page++) {
        if (page >= MAX_ISSUE_PAGES) throw new GithubError(`more than ${MAX_ISSUE_PAGES} pages ${what}`, { what, over: true });
        const res = await send(url, { method: 'GET' }, what);
        const json = await jsonOf(res, what);
        if (!Array.isArray(json)) throw new GithubError(`the answer to ${what} was not a list`, { what });
        items.push(...json.map((c) => ({ id: c.id, node: c.node_id ?? null, body: String(c.body ?? ''), user: { login: c.user?.login ?? 'ghost', type: c.user?.type ?? 'User' }, created_at: c.created_at, updated_at: c.updated_at })));
        const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers?.get?.('link') ?? '')?.[1];
        if (!next) return items;
        if (new URL(next).origin !== root.origin) throw new GithubError(`a next page of ${what} left the API`, { what });
        url = next;
      }
    },
    async uneditedComments(comments) {
      const what = 'reading when a comment was edited';
      const nodes = comments.map((c) => c.node).filter(Boolean);
      const found = [];
      for (let i = 0; i < nodes.length; i += PAGE_SIZE) {
        const list = (await graphql(EDITS, { ids: nodes.slice(i, i + PAGE_SIZE) }, what))?.nodes;
        if (!Array.isArray(list)) throw new GithubError(`the answer to ${what} was not a list`, { what });
        found.push(...list);
      }
      return found.filter((n) => n?.lastEditedAt === null).map((n) => n.databaseId);
    },
    async pushes({ repo, branch }) {
      const what = 'reading the pushes of the branch';
      const list = await rest('GET', `/repos/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=${PAGE_SIZE}`, what);
      if (!Array.isArray(list)) throw new GithubError(`the answer to ${what} was not a list`, { what });
      return list.map((a) => ({ before: String(a.before ?? ''), after: String(a.after ?? ''), at: Date.parse(a.timestamp ?? '') }));
    },
    async reviews({ repo, number }) {
      const what = 'reading the pull request reviews';
      let url = `${prefix}/repos/${repo}/pulls/${number}/reviews?per_page=100`;
      const items = [];
      for (let page = 0; ; page++) {
        if (page >= MAX_ISSUE_PAGES) throw new GithubError(`more than ${MAX_ISSUE_PAGES} pages ${what}`, { what, over: true });
        const res = await send(url, { method: 'GET' }, what);
        const json = await jsonOf(res, what);
        if (!Array.isArray(json)) throw new GithubError(`the answer to ${what} was not a list`, { what });
        items.push(...json.map((r) => ({
          id: r.id, state: String(r.state ?? ''), body: String(r.body ?? ''), user: { login: r.user?.login ?? 'ghost', type: r.user?.type ?? 'User' },
          commit_id: r.commit_id ?? null, submitted_at: r.submitted_at ?? null,
        })));
        const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers?.get?.('link') ?? '')?.[1];
        if (!next) return items;
        if (new URL(next).origin !== root.origin) throw new GithubError(`a next page of ${what} left the API`, { what });
        url = next;
      }
    },
    async fileAt({ repo, path, ref }) {
      const what = 'reading a file';
      const encoded = String(path).split('/').map(encodeURIComponent).join('/');
      const json = await rest('GET', `/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, what, { allow: [404] });
      if (json === null) return null;
      if (Array.isArray(json) || json?.type !== 'file') throw new GithubError(`${path} is not a file`, { what });
      const size = Number(json.size);
      if (!Number.isFinite(size) || size > MAX_FILE_BYTES) return { size, text: '' };
      return { size, text: Buffer.from(String(json.content ?? ''), 'base64').toString('utf8') };
    },
    async checkRuns({ repo, sha }) {
      const r = await listPaged(`/repos/${repo}/commits/${sha}/check-runs?filter=latest`, 'reading the check runs', { key: 'check_runs' });
      return { over: r.over, items: r.items.map((c) => ({ id: c.id, name: String(c.name ?? ''), status: String(c.status ?? ''), conclusion: c.conclusion ?? null, app: c.app?.id ?? null, suite: c.check_suite?.id ?? null })) };
    },
    async workflowRuns({ repo, sha }) {
      const r = await listPaged(`/repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}`, 'reading the workflow runs', { key: 'workflow_runs' });
      return { over: r.over, items: r.items.map((w) => ({ id: w.id, path: String(w.path ?? ''), suite: w.check_suite_id ?? null })) };
    },
    async combinedStatus({ repo, sha }) {
      const r = await listPaged(`/repos/${repo}/commits/${sha}/status`, 'reading the commit statuses', { key: 'statuses' });
      return { over: r.over, items: r.items.map((c) => ({ context: String(c.context ?? ''), state: String(c.state ?? '') })) };
    },
    async checkSuites({ repo, sha }) {
      const r = await listPaged(`/repos/${repo}/commits/${sha}/check-suites`, 'reading the check suites', { key: 'check_suites' });
      return { over: r.over, items: r.items.map((c) => ({ id: c.id, status: String(c.status ?? ''), conclusion: c.conclusion ?? null })) };
    },
    async pullFiles({ repo, number }) {
      const r = await listPaged(`/repos/${repo}/pulls/${number}/files`, 'reading the changed files');
      return { over: r.over, items: r.items.flatMap((f) => [String(f.filename ?? ''), ...(f.previous_filename ? [String(f.previous_filename)] : [])]) };
    },
    async issueEvents({ repo, number }) {
      const r = await listPaged(`/repos/${repo}/issues/${number}/events`, 'reading the label events');
      return {
        over: r.over,
        items: r.items.map((e) => ({ event: String(e.event ?? ''), label: e.label?.name ?? null, actor: e.actor?.login ?? null, created_at: e.created_at ?? null, dismissed: e.dismissed_review ? { id: e.dismissed_review.review_id, state: e.dismissed_review.state } : null })),
      };
    },
    async runJobs({ repo, runId }) {
      const r = await listPaged(`/repos/${repo}/actions/runs/${runId}/jobs?filter=latest`, 'reading the jobs of this run', { key: 'jobs' });
      const ids = r.items.map((j) => /\/check-runs\/([0-9]+)$/.exec(String(j.check_run_url ?? ''))?.[1]).filter(Boolean).map(Number);
      return { over: r.over, items: ids };
    },
    async labelExists({ repo, name }) {
      return (await rest('GET', `/repos/${repo}/labels/${nameOf(name)}`, 'reading a label', { allow: [404] })) !== null;
    },
    async addLabels({ repo, number, labels }) {
      await rest('POST', `/repos/${repo}/issues/${number}/labels`, 'adding a label', { body: { labels } });
    },
    async removeLabel({ repo, number, name }) {
      await rest('DELETE', `/repos/${repo}/issues/${number}/labels/${nameOf(name)}`, 'removing a label', { allow: [404] });
    },
    async createCheckRun({ repo, head, name, conclusion, title, summary }) {
      await rest('POST', `/repos/${repo}/check-runs`, 'publishing a check', { body: { name, head_sha: head, status: 'completed', conclusion, output: { title, summary } } });
    },
    async dismissReview({ repo, number, id, message }) {
      await rest('PUT', `/repos/${repo}/pulls/${number}/reviews/${id}/dismissals`, 'dismissing a review', { body: { message, event: 'DISMISS' } });
    },
    async addIssueComment({ repo, number, body }) {
      const json = await rest('POST', `/repos/${repo}/issues/${number}/comments`, 'posting a comment', { body: { body } });
      return { id: json?.id ?? null };
    },
  };
}
