import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadIssueImages } from './automation-images.mjs';
import { isBotComment, isOwnComment, isTrustedCommenter, postedCommentIds } from './automations.mjs';

const PICTURE_COMMENTS = 50;
import { readEgressPolicy, decide as egressDecide } from './egress-proxy.mjs';

const FULL = 'application/vnd.github.full+json';
const LAST_PAGE_RE = /[?&]page=(\d+)[^>]*>;\s*rel="last"/;

export async function newestItems(ghApi, { repo, path, accept, want = 30, perPage = 100 }) {
  const base = `${path}${path.includes('?') ? '&' : '?'}per_page=${perPage}`;
  const ask = (p) => ghApi({ repo, path: p, ...(accept ? { accept } : {}) });
  const first = await ask(base);
  if (!first.ok) return first;
  const last = Number(LAST_PAGE_RE.exec(String(first.link || ''))?.[1] || 1);
  if (last <= 1) return { ok: true, items: Array.isArray(first.json) ? first.json : [] };
  const tail = await ask(`${base}&page=${last}`);
  if (!tail.ok) return tail;
  let items = Array.isArray(tail.json) ? tail.json : [];
  if (items.length < want) {
    const prev = last - 1 === 1 ? first : await ask(`${base}&page=${last - 1}`);
    if (!prev.ok) return prev;
    items = [...(Array.isArray(prev.json) ? prev.json : []), ...items];
  }
  return { ok: true, items: items.slice(-want) };
}

export function githubLabelOps(ghApi) {
  return {
    removeLabel: async ({ repo, number, label }) => {
      const r = await ghApi({ role: 'write', repo, method: 'DELETE', path: `repos/${repo}/issues/${Number(number)}/labels/${encodeURIComponent(label)}` });
      return r.ok || r.status === 404 ? { ok: true } : r;
    },
    labelExists: async ({ repo, name }) => {
      const r = await ghApi({ repo, path: `repos/${repo}/labels/${encodeURIComponent(name)}` });
      return r.ok ? { ok: true, exists: true } : r.status === 404 ? { ok: true, exists: false } : r;
    },
    createLabel: async ({ repo, name }) => {
      const r = await ghApi({ role: 'write', repo, method: 'POST', path: `repos/${repo}/labels`, body: { name, color: 'ededed' } });
      return r.ok || r.status === 422 ? { ok: true } : r;
    },
  };
}

export function pictureSources({ issue = null, comments = [], filter = {}, ownLogins = [], issueTrusted = false } = {}) {
  const sources = []; const skipped = [];
  const hasPicture = (html) => /<img\b/i.test(String(html || ''));
  if (issue?.body_html) {
    if (issueTrusted) sources.push({ from: 'the issue', html: issue.body_html });
    else if (hasPicture(issue.body_html)) skipped.push({ from: 'the issue', why: 'its author is not trusted, not loaded' });
  }
  for (const c of Array.isArray(comments) ? comments : []) {
    if (!c?.body_html) continue;
    const from = `a comment by @${c.user?.login || 'unknown'}`;
    // Why: A trusted bot can repeat an outsider's picture, so its comments are left out before the trust check.
    if (isBotComment(c) || isOwnComment(c, { ownLogins })) continue;
    if (isTrustedCommenter(c, filter)) sources.push({ from, html: c.body_html });
    else if (hasPicture(c.body_html)) skipped.push({ from, why: 'untrusted commenter, not loaded' });
  }
  return { sources, skipped };
}

export function createGithubIssuePictures({ ghApi, fetch: doFetch = globalThis.fetch, tmp = tmpdir,
  allowHost = (host) => egressDecide(host, readEgressPolicy(process.env)).ok } = {}) {
  const none = (skipped = []) => ({ files: [], skipped, cleanup: () => {} });
  return async ({ repo, number, filter = {}, ownLogins = [], issueTrusted = false }) => {
    const issue = await ghApi({ repo, path: `repos/${repo}/issues/${Number(number)}`, accept: FULL });
    if (!issue.ok) return none();
    const c = await newestItems(ghApi, { repo, path: `repos/${repo}/issues/${Number(number)}/comments`, accept: FULL, want: PICTURE_COMMENTS });
    const posted = postedCommentIds(repo, (c.ok ? c.items : []).map((x) => x?.id));
    // Why: Worca can post as a trusted person, and its comment can quote an outsider's picture.
    const comments = (c.ok ? c.items : []).filter((x) => !(x?.id != null && posted.has(String(x.id))));
    const picked = pictureSources({ issue: issue.json, comments, filter, ownLogins, issueTrusted });
    const got = await downloadIssueImages(picked.sources, { fetch: doFetch, allowHost });
    const skipped = [...picked.skipped, ...got.skipped];
    if (!got.images.length) return none(skipped);
    const dir = await mkdtemp(join(tmp(), 'worca-issue-pictures-'));
    const files = [];
    for (const img of got.images) {
      const p = join(dir, img.name);
      await writeFile(p, img.bytes, { mode: 0o600 });
      files.push({ name: img.name, path: p, sha256: img.sha256, from: img.from });
    }
    return { files, skipped, cleanup: () => rm(dir, { recursive: true, force: true }).catch(() => {}) };
  };
}
