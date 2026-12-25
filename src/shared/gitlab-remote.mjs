// src/shared/gitlab-remote.mjs
// GitLab remote identity, shared by the server (forge.mjs, metrics, clone, merge requests) and browser code:
// pure, no imports. A repository is { host, owner: <full namespace>, repo: <project> }; owner keeps every
// group/subgroup segment, so `group/sub/project` never collapses to `sub/project`. A merge-request web URL
// is <webBase>/<owner>/<repo>/-/merge_requests/<iid> (a tail after the iid is ignored); an issue URL is the
// same path with /-/issues/<n>.
// `<webBase>` is the instance's web base (`https://<host>` or `https://<host>/<prefix>` for a self-managed
// install served under a sub-path); the core caller passes `gitlabWebBase(host, env)`. This module never
// reads the environment, and knows only the fixed public host — the self-managed allow-list lives in core.

export const GITLAB_HOST = 'gitlab.com';
// A segment starts with a letter, digit or '_' (GitLab allows a leading '_' in a namespace path and forbids '-'),
// then any of the path alphabet. '_'-leading namespaces keep their identity instead of collapsing to a null slug.
const SEG_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const NUM_RE = /^\d+$/;

const MR_MARKER = 'merge_requests';
const ISSUE_MARKER = 'issues';

/** True for the fixed public host gitlab.com only (not api./www., not a look-alike). Never throws and never
 *  coerces: a non-string (an array, an object that stringifies to the host, a null-prototype object) is false. */
export function isGitlabHost(host) {
  return typeof host === 'string' && host.toLowerCase() === GITLAB_HOST;
}

/** host + path segments (already split, no '.git', no trailing '/') → { host, owner, repo } | null. */
export function parseGitlabProjectPath(host, segs) {
  if (typeof host !== 'string' || !Array.isArray(segs)) return null;
  if (segs.length < 2) return null;
  if (!segs.every((s) => typeof s === 'string' && SEG_RE.test(s))) return null;
  return {
    host: host.toLowerCase(),
    owner: segs.slice(0, -1).join('/'),
    repo: segs[segs.length - 1],
  };
}

/** The canonical web URL of a merge request. `owner` may contain '/'; `webBase` carries no trailing '/'. */
export function gitlabMrUrl({ host, owner, repo }, iid, webBase = null) {
  const base = webBase || `https://${host}`;
  return `${base}/${owner}/${repo}/-/merge_requests/${iid}`;
}

function webBaseParts(webBase) {
  let u;
  try { u = new URL(String(webBase || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname) return null;
  return { host: u.hostname.toLowerCase(), segs: u.pathname.split('/').filter(Boolean) };
}

function parseWebUrl(url, webBase, marker) {
  let u;
  try { u = new URL(String(url || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !u.hostname) return null;
  const segs = u.pathname.split('/').filter(Boolean);

  let projectSegs;
  let host;
  if (webBase != null) {
    const base = webBaseParts(webBase);
    if (!base) return null;
    if (u.hostname.toLowerCase() !== base.host) return null;
    if (base.segs.length > segs.length) return null;
    if (!base.segs.every((s, i) => s === segs[i])) return null;
    projectSegs = segs.slice(base.segs.length);
    host = base.host;
  } else {
    projectSegs = segs;
    host = u.hostname.toLowerCase();
  }

  const i = projectSegs.findIndex((s, j) => s === '-' && projectSegs[j + 1] === marker);
  // A tail after the number (/diffs, /files, /notes) is ignored, so one parser answers for every module that reads
  // a merge-request or issue URL (forge.mjs, metrics, the client, the run model and the chat chips agree).
  if (i < 0 || projectSegs.length < i + 3) return null;
  const raw = projectSegs[i + 2];
  if (!NUM_RE.test(raw)) return null;
  const number = Number(raw);
  if (number <= 0 || !Number.isSafeInteger(number)) return null;

  const coords = parseGitlabProjectPath(host, projectSegs.slice(0, i));
  if (!coords) return null;
  return { coords, number };
}

/** A merge-request web URL → { host, owner, repo, number, url } (url canonical) | null. `number` is the iid. */
export function parseGitlabMrUrl(url, webBase = null) {
  const parsed = parseWebUrl(url, webBase, MR_MARKER);
  if (!parsed) return null;
  return { ...parsed.coords, number: parsed.number, url: gitlabMrUrl(parsed.coords, parsed.number, webBase) };
}

/** A GitLab issue web URL (…/-/issues/<n>) → { host, owner, repo, number } | null. */
export function parseGitlabIssueUrl(url, webBase = null) {
  const parsed = parseWebUrl(url, webBase, ISSUE_MARKER);
  if (!parsed) return null;
  return { ...parsed.coords, number: parsed.number };
}
