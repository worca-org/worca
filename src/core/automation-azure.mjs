import { adoFetch, threadReplyRequest } from './pr/azure.mjs';
import { watchFailure } from './pr/rest.mjs';
import { azurePrUrl } from '../shared/azure-remote.mjs';
import { readAzureCredentials } from './azure-credentials.mjs';
import { createHash } from 'node:crypto';
import { OWN_IDENTITY_TTL_MS, OWN_IDENTITY_RETRY_MS } from './automation-identity.mjs';
import { issueEvent, prEvent } from './automations.mjs';
import { readStamp } from './automation-reviews.mjs';

const enc = encodeURIComponent;
const COMMENTS_VERSION = '7.1-preview.4';
const CLOSED_STATES = new Set(['Closed', 'Done', 'Removed', 'Resolved', 'Completed']);
const FIELDS = ['System.Id', 'System.Title', 'System.State', 'System.Tags', 'System.CreatedDate', 'System.ChangedDate',
  'System.CreatedBy', 'System.Description', 'Microsoft.VSTS.TCM.ReproSteps', 'System.TeamProject', 'System.WorkItemType'];
const WIQL_TOP = 200;

export function parseAzureRepo(repo) {
  const m = /^dev\.azure\.com\/([^/]+)\/([^/]+)\/([^/]+)$/i.exec(String(repo || ''));
  return m ? { org: m[1], project: m[2], repo: m[3] } : null;
}
const repoSlug = ({ org, project, repo }) => `dev.azure.com/${org}/${project}/${repo}`;
const projectBase = (c) => `https://dev.azure.com/${enc(c.org)}/${enc(c.project)}`;
const repoApi = (c) => `${projectBase(c)}/_apis/git/repositories/${enc(c.repo)}`;
const branchOf = (ref) => (typeof ref === 'string' && ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null);
const login = (identity) => (identity && typeof identity === 'object' ? identity.uniqueName || identity.displayName || identity.id || null
  : typeof identity === 'string' ? identity.replace(/^.*<([^>]+)>\s*$/, '$1') : null);

export function htmlText(html) {
  const tags = (s, re, to) => { const at = s.lastIndexOf('>') + 1; return s.slice(0, at).replace(re, to) + s.slice(at); };
  return tags(tags(tags(tags(String(html || ''), /<\s*br\s*\/?>/gi, '\n'), /<\/(p|div|li|h\d|tr)>/gi, '\n'), /<li[^>]*>/gi, '- '), /<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n').trim();
}

export function workItemIssue(c, w) {
  const f = (w && w.fields) || {};
  const id = Number(w?.id ?? f['System.Id']);
  return {
    number: id,
    html_url: `${projectBase({ ...c, project: f['System.TeamProject'] || c.project })}/_workitems/edit/${id}`,
    title: String(f['System.Title'] || `#${id}`),
    body: htmlText(f['System.Description'] || f['Microsoft.VSTS.TCM.ReproSteps'] || ''),
    state: CLOSED_STATES.has(f['System.State']) ? 'closed' : 'open',
    user: { login: login(f['System.CreatedBy']) },
    author_association: 'MEMBER',
    labels: String(f['System.Tags'] || '').split(';').map((t) => t.trim()).filter(Boolean),
    type: f['System.WorkItemType'] ? { name: String(f['System.WorkItemType']) } : null,
    created_at: f['System.CreatedDate'] || null,
    updated_at: f['System.ChangedDate'] || f['System.CreatedDate'] || null,
  };
}

export function azurePull(c, pr) {
  return {
    number: pr.pullRequestId,
    html_url: azurePrUrl(c, pr.pullRequestId),
    title: String(pr.title || ''),
    body: String(pr.description || ''),
    state: pr.status === 'active' ? 'open' : 'closed',
    draft: pr.isDraft === true,
    user: { login: login(pr.createdBy) },
    author_association: 'MEMBER',
    labels: (Array.isArray(pr.labels) ? pr.labels : []).filter((l) => l && l.active !== false).map((l) => l.name).filter(Boolean),
    created_at: pr.creationDate || null,
    updated_at: pr.creationDate || null,
    pull_request: {},
    mergeable: pr.mergeStatus === 'conflicts' ? false : pr.mergeStatus === 'succeeded' ? true : null,
    head: { sha: pr.lastMergeSourceCommit?.commitId || null, ref: branchOf(pr.sourceRefName),
      repo: { full_name: pr.forkSource ? `${repoSlug(c)}:fork` : repoSlug(c) } },
    base: { ref: branchOf(pr.targetRefName), repo: { full_name: repoSlug(c) } },
  };
}

const failure = (e) => ({ ...watchFailure(e), status: e?.status || null });

export function createAzureAutomationHost({ env = () => process.env, fetchHead, now = Date.now } = {}) {
  const ownCache = new Map();
  const E = () => (typeof env === 'function' ? env() : env);
  const boards = (role) => {
    const e = E();
    const t = String(e.WORCA_ADO_BOARDS_TOKEN || '').trim() || (role === 'write' ? readAzureCredentials(e).write : readAzureCredentials(e).read);
    return t ? { authorization: `Basic ${Buffer.from(`:${t}`).toString('base64')}` } : null;
  };
  const wi = (role, url, opts = {}) => adoFetch(role, url, { env: E(), auth: boards(role), ...opts });
  const code = (role, url, opts = {}) => adoFetch(role, url, { env: E(), ...opts });
  const coords = (repo) => {
    const c = parseAzureRepo(repo);
    if (!c) throw Object.assign(new Error(`not an Azure DevOps repository: ${repo}`), { kind: 'failed' });
    return c;
  };
  const codeIdentity = async (c) => {
    const { json } = await code('write', `https://dev.azure.com/${enc(c.org)}/_apis/connectionData`, { version: '7.1-preview.1' });
    const id = json?.authenticatedUser?.id;
    if (!id) throw new Error('no authenticated user');
    return id;
  };
  const threadComments = (number, t) => {
    const live = (t.comments || []).filter((x) => x && !x.isDeleted && x.commentType === 'text');
    const ctx = t.threadContext;
    const path = ctx?.filePath ? String(ctx.filePath).replace(/^\/+/, '') : undefined;
    const line = ctx?.rightFileStart?.line;
    const first = (t.comments || [])[0]?.id;
    return live.map((x) => ({ id: `${t.id}.${x.id}`, threadId: String(t.id), inReplyTo: x.id === 1 ? null : first,
      ...(path ? { path } : {}), ...(line != null ? { line } : {}), body: x.content, user: { login: login(x.author) },
      author_association: 'MEMBER', created_at: x.publishedDate, updated_at: x.lastUpdatedDate, number: Number(number) }));
  };
  const getPullRaw = async (c, number) => (await code('read', `${repoApi(c)}/pullrequests/${Number(number)}`)).json;

  return {
    async listIssues({ repo, since }) {
      try {
        const c = coords(repo);
        const q = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.ChangedDate] >= '${String(since).replace(/'/g, '')}' ORDER BY [System.ChangedDate] ASC`;
        const { json: w } = await wi('read', `${projectBase(c)}/_apis/wit/wiql?timePrecision=true&$top=${WIQL_TOP}`, { method: 'POST', body: { query: q } });
        const ids = (Array.isArray(w?.workItems) ? w.workItems : []).map((x) => x.id).filter(Number.isSafeInteger);
        let items = [];
        if (ids.length) {
          const { json: b } = await wi('read', `https://dev.azure.com/${enc(c.org)}/_apis/wit/workitemsbatch`,
            { method: 'POST', body: { ids, fields: FIELDS, errorPolicy: 'Omit' } });
          items = (Array.isArray(b?.value) ? b.value : []).filter(Boolean).map((x) => workItemIssue(c, x));
        }
        const { json: p } = await code('read', `${repoApi(c)}/pullrequests?searchCriteria.status=active&$top=100`);
        const pulls = (Array.isArray(p?.value) ? p.value : []).map((x) => azurePull(c, x));
        return { ok: true, items: [...items, ...pulls], etag: null };
      } catch (e) { return failure(e); }
    },
    async getIssue({ repo, number }) {
      try {
        const c = coords(repo);
        const { json } = await wi('read', `${projectBase(c)}/_apis/wit/workitems/${Number(number)}?$expand=fields`);
        return { ok: true, issue: workItemIssue(c, json) };
      } catch (e) { return failure(e); }
    },
    async getPr({ repo, number }) {
      try { const c = coords(repo); return { ok: true, pr: azurePull(c, await getPullRaw(c, number)) }; }
      catch (e) { return failure(e); }
    },
    async listComments({ repo, since, numbers = [] }) {
      try {
        const c = coords(repo);
        const items = [];
        for (const n of [...new Set(numbers)].filter(Number.isSafeInteger)) {
          const { json } = await wi('read', `${projectBase(c)}/_apis/wit/workItems/${n}/comments`, { version: COMMENTS_VERSION });
          for (const x of Array.isArray(json?.comments) ? json.comments : []) {
            const at = x.modifiedDate || x.createdDate;
            if (since && at < since) continue;
            items.push({ id: x.id, body: htmlText(x.text), user: { login: login(x.createdBy) }, author_association: 'MEMBER',
              issue_url: `${projectBase(c)}/_apis/wit/workItems/${n}`, created_at: x.createdDate, updated_at: at });
          }
        }
        return { ok: true, items };
      } catch (e) { return failure(e); }
    },
    async reviewComments({ repo, since, numbers = [] }) {
      try {
        const c = coords(repo);
        const items = [];
        for (const n of [...new Set(numbers)].filter(Number.isSafeInteger)) {
          const { json } = await code('read', `${repoApi(c)}/pullRequests/${n}/threads`);
          for (const t of Array.isArray(json?.value) ? json.value : []) {
            if (t?.isDeleted) continue;
            for (const x of threadComments(n, t)) if (!since || x.updated_at > since) items.push(x);
          }
        }
        return { ok: true, items };
      } catch (e) { return failure(e); }
    },
    async reviewBodies({ repo, number }) {
      try {
        const c = coords(repo);
        const { json } = await code('read', `${repoApi(c)}/pullRequests/${Number(number)}/threads`);
        const items = [];
        for (const t of Array.isArray(json?.value) ? json.value : []) {
          if (t?.isDeleted) continue;
          const first = (t.comments || []).find((x) => x && !x.isDeleted && (x.commentType === 1 || x.commentType === 'text'));
          if (first) items.push({ login: login(first.author) || '', body: String(first.content ?? ''), association: 'MEMBER' });
        }
        return { ok: true, items };
      } catch (e) { return failure(e); }
    },
    async reviewThread({ repo, number, threadId }) {
      try {
        const c = coords(repo);
        const { json: t } = await code('read', `${repoApi(c)}/pullRequests/${Number(number)}/threads/${Number(threadId)}`);
        const comments = threadComments(number, t);
        return { ok: true, thread: { id: String(t.id), number: Number(number), path: comments[0]?.path, line: comments[0]?.line, comments } };
      } catch (e) { return failure(e); }
    },
    async replyInThread({ repo, number, threadId, body }) {
      try {
        const c = coords(repo);
        const { json } = await code('write', `${repoApi(c)}/pullRequests/${Number(number)}/threads/${Number(threadId)}/comments`,
          { method: 'POST', body: threadReplyRequest(body) });
        return { ok: true, ...(json?.id != null ? { id: json.id } : {}) };
      } catch (e) { return failure(e); }
    },
    async setThreadState({ repo, number, threadId, state }) {
      try {
        const c = coords(repo);
        await code('write', `${repoApi(c)}/pullRequests/${Number(number)}/threads/${Number(threadId)}`,
          { method: 'PATCH', body: { status: state === 'fixed' ? 2 : 4 } });
        return { ok: true };
      } catch (e) { return failure(e); }
    },
    async issueComments({ repo, number }) {
      return this.listComments({ repo, since: null, numbers: [Number(number)] });
    },
    async addLabels({ repo, number, labels }) {
      try {
        const c = coords(repo);
        const url = `${projectBase(c)}/_apis/wit/workitems/${Number(number)}`;
        const { json } = await wi('read', `${url}?fields=System.Tags`);
        const have = String(json?.fields?.['System.Tags'] || '').split(';').map((t) => t.trim()).filter(Boolean);
        const all = [...new Set([...have, ...labels])];
        if (all.length === have.length) return { ok: true };
        await adoFetch('write', url, { env: E(), method: 'PATCH', body: [{ op: 'add', path: '/fields/System.Tags', value: all.join('; ') }],
          auth: { ...boards('write'), 'content-type': 'application/json-patch+json' } });
        return { ok: true };
      } catch (e) { return failure(e); }
    },
    async removeLabel({ repo, number, label }) {
      try {
        const c = coords(repo);
        const url = `${projectBase(c)}/_apis/wit/workitems/${Number(number)}`;
        const { json } = await wi('read', `${url}?fields=System.Tags`);
        const have = String(json?.fields?.['System.Tags'] || '').split(';').map((t) => t.trim()).filter(Boolean);
        const keep = have.filter((t) => t.toLowerCase() !== String(label).toLowerCase());
        if (keep.length === have.length) return { ok: true };
        await adoFetch('write', url, { env: E(), method: 'PATCH', body: [{ op: 'add', path: '/fields/System.Tags', value: keep.join('; ') }],
          auth: { ...boards('write'), 'content-type': 'application/json-patch+json' } });
        return { ok: true };
      } catch (e) { return failure(e); }
    },
    async comment({ repo, number, body }) {
      try {
        const c = coords(repo);
        const { json } = await wi('write', `${projectBase(c)}/_apis/wit/workItems/${Number(number)}/comments?format=markdown`,
          { method: 'POST', version: COMMENTS_VERSION, body: { text: String(body || '') } });
        return { ok: true, ...(json?.id != null ? { id: json.id } : {}) };
      } catch (e) { return failure(e); }
    },
    async review({ repo, number, review, stamp = null }) {
      let added = 0;
      try {
        const c = coords(repo);
        const threads = `${repoApi(c)}/pullRequests/${Number(number)}/threads`;
        const have = new Set();
        const want = readStamp(review.body);
        let summaryThere = false;
        if (stamp) {
          const { json } = await code('read', threads);
          for (const t of Array.isArray(json?.value) ? json.value : []) {
            if (t?.isDeleted) continue;
            const first = (t.comments || []).find((x) => x && !x.isDeleted && (x.commentType === 1 || x.commentType === 'text'));
            if (first) have.add(String(first.content ?? ''));
            const got = !t.threadContext && first ? readStamp(first.content) : null;
            if (got && want && got.head === want.head && got.key === want.key) summaryThere = true;
          }
        }
        if (!summaryThere && !have.has(review.body)) {
          await code('write', threads, { method: 'POST', body: { comments: [{ parentCommentId: 0, content: review.body, commentType: 1 }], status: 4 } });
          added++;
        }
        const lines = review.comments || [];
        let failed = 0;
        for (const x of lines) {
          const content = stamp ? `${x.body}\n\n${stamp}` : x.body;
          const placed = `\`${x.path}:${x.line}\`\n\n${content}`;
          if (have.has(content) || have.has(placed)) continue;
          const bodyOf = (text) => ({ comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: 1 });
          const threadContext = { filePath: `/${String(x.path).replace(/^\/+/, '')}`, rightFileStart: { line: x.line, offset: 1 }, rightFileEnd: { line: x.line, offset: 1 } };
          try {
            // Why: Azure refuses a line it cannot place every time, so that comment goes to the pull request itself.
            await code('write', threads, { method: 'POST', body: { ...bodyOf(content), threadContext } })
              .catch((e) => { if (failure(e).status !== 400) throw e; return code('write', threads, { method: 'POST', body: bodyOf(placed) }); });
            added++;
          } catch { failed++; }
        }
        let vote;
        if (review.event === 'REQUEST_CHANGES') {
          try {
            const id = await codeIdentity(c);
            await code('write', `${repoApi(c)}/pullRequests/${Number(number)}/reviewers/${encodeURIComponent(id)}`, { method: 'PUT', version: '7.1', body: { vote: -5 } });
            vote = { ok: true, value: -5 };
          } catch (e) { vote = { ok: false, error: failure(e).error }; }
        }
        if (failed) return { ok: false, status: null, error: `${failed} of ${lines.length} line comments were not posted`, added };
        return { ok: true, added, ...(vote ? { vote } : {}) };
      } catch (e) { return { ...failure(e), added }; }
    },
    async prFiles({ repo, number }) {
      try {
        const c = coords(repo);
        const pr = `${repoApi(c)}/pullRequests/${Number(number)}`;
        const { json: it } = await code('read', `${pr}/iterations`);
        const last = (Array.isArray(it?.value) ? it.value : []).reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
        if (!last) return { ok: true, files: [] };
        const { json: ch } = await code('read', `${pr}/iterations/${last}/changes?$top=1000`);
        return { ok: true, files: (Array.isArray(ch?.changeEntries) ? ch.changeEntries : [])
          .map((x) => String(x?.item?.path || '').replace(/^\/+/, '')).filter(Boolean) };
      } catch (e) { return failure(e); }
    },
    async fetchPrHead({ projectDir, repo, number, headSha }) {
      try {
        const c = coords(repo);
        const raw = await getPullRaw(c, number);
        if (raw.forkSource) return { ok: false, error: 'pull requests from a fork are not reviewed on Azure DevOps yet' };
        const branch = branchOf(raw.sourceRefName);
        if (!branch) return { ok: false, error: 'the pull request has no source branch' };
        const r = await fetchHead({ projectDir, repo, number, branch });
        if (!r?.ok) return r || { ok: false, error: 'fetch failed' };
        if (headSha && r.sha && r.sha !== headSha) return { ok: false, error: 'the pull request moved while Worca fetched it' };
        return r;
      } catch (e) { return failure(e); }
    },
    async ownLogins(repo) {
      const c = parseAzureRepo(repo);
      if (!c) return { logins: [], complete: false };
      const e = E(); const creds = readAzureCredentials(e);
      const key = `${c.org.toLowerCase()}|${createHash('sha256').update([creds.read || '', creds.write || '', String(e.WORCA_ADO_BOARDS_TOKEN || '')].join('|')).digest('hex').slice(0, 16)}`;
      const hit = ownCache.get(key);
      if (hit && now() < hit.until) return hit.value;
      const url = `https://dev.azure.com/${enc(c.org)}/_apis/connectionData`;
      const who = async (get) => {
        const { json } = await get(url);
        const u = json?.authenticatedUser;
        const names = [u?.properties?.Account?.$value, u?.providerDisplayName].filter((x) => typeof x === 'string' && x);
        if (!names.length) throw new Error('no authenticated user');
        return names;
      };
      const out = new Set(); let complete = true;
      for (const get of [(u) => code('write', u, { version: '7.1-preview.1' }), (u) => wi('write', u, { version: '7.1-preview.1' })]) {
        try { for (const n of await who(get)) out.add(n); } catch { complete = false; }
      }
      const value = { logins: [...out], complete };
      ownCache.set(key, { value, until: now() + (complete ? OWN_IDENTITY_TTL_MS : OWN_IDENTITY_RETRY_MS) });
      return value;
    },
  };
}

function payloadCoords(payload) {
  const r = payload?.resource || {};
  const fromUrl = (u) => /^https:\/\/dev\.azure\.com\/([^/]+)\//i.exec(String(u || ''))?.[1] || null;
  const org = fromUrl(payload?.resourceContainers?.account?.baseUrl) || fromUrl(r.url) || fromUrl(r.repository?.url)
    || fromUrl(r.repository?.webUrl) || fromUrl(r.revision?.url);
  return org ? decodeURIComponent(org) : null;
}

export function azureWebhookItems(payload, repos = []) {
  const type = String(payload?.eventType || '');
  const org = payloadCoords(payload);
  if (!org) return [];
  const known = repos.map((r) => ({ slug: r, c: parseAzureRepo(r) })).filter((x) => x.c && x.c.org.toLowerCase() === org.toLowerCase());
  const r = payload.resource || {};
  if (type === 'workitem.created' || type === 'workitem.updated' || type === 'workitem.commented') {
    const w = type === 'workitem.updated' ? { id: r.workItemId ?? r.revision?.id, fields: r.revision?.fields || {} } : r;
    const project = w.fields?.['System.TeamProject'];
    const out = [];
    for (const { slug, c } of known.filter((x) => !project || x.c.project.toLowerCase() === String(project).toLowerCase())) {
      const issue = workItemIssue(c, w);
      if (!Number.isSafeInteger(issue.number)) continue;
      if (type === 'workitem.commented') {
        out.push({ kind: 'comment', repo: slug, number: issue.number, comment: { body: htmlText(w.fields?.['System.History'] || ''),
          user: { login: login(w.fields?.['System.ChangedBy']) }, author_association: 'MEMBER', created_at: w.fields?.['System.ChangedDate'] || null } });
      } else out.push({ kind: 'event', ev: issueEvent(slug, issue) });
    }
    return out;
  }
  if (type === 'git.pullrequest.created' || type === 'git.pullrequest.updated') {
    const name = r.repository?.name; const project = r.repository?.project?.name;
    const hit = known.find((x) => x.c.repo.toLowerCase() === String(name || '').toLowerCase()
      && x.c.project.toLowerCase() === String(project || '').toLowerCase());
    if (!hit || !Number.isSafeInteger(r.pullRequestId)) return [];
    return [{ kind: 'event', ev: prEvent(hit.slug, azurePull(hit.c, r)) }];
  }
  return [];
}
