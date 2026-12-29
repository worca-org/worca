import { devNull, tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RESOLVE_LIMITS, load as loadTexts } from './texts.mjs';
import { load as loadMerge } from './merge.mjs';

const SHA_RE = /^[0-9a-f]{40,64}$/i;
const quietRemove = (dir) => rm(dir, { recursive: true, force: true }).catch(() => {});
const imp = (app, file) => import(pathToFileURL(join(app, file)).href);

export async function load(app) {
  const { gitEnvFor, hostLookupNeeded, githubOnlyEnv } = await imp(app, 'src/core/host-credentials.mjs');
  const { parseRemoteUrl } = await imp(app, 'src/core/forge.mjs');
  const { remoteInfo, scrubGitText } = await imp(app, 'src/core/git-sync.mjs');
  const { isSafeBranchName } = await imp(app, 'src/shared/branch-name.mjs');
  const { conflictGit, conflictVerify, cleanGitEnv, firstError } = await loadMerge(app);
  const { result } = await loadTexts(app);

  async function credEnv(role, url) {
    const base = cleanGitEnv(process.env);
    if (!parseRemoteUrl(url)) return { env: base, error: null };
    if (role === 'read') return gitEnvFor('read', url, { readAsPerson: true, base });
    return hostLookupNeeded({ push: true }) ? gitEnvFor('write', url, { base }) : githubOnlyEnv('write', { repo: null });
  }

  async function remoteAddress({ dir, remote = 'origin', git = conflictGit } = {}) {
    const info = await remoteInfo(dir, remote);
    if (!info.ok) return { ok: false, error: 'I could not read the remote\'s address' };
    const pushed = await git(['remote', 'get-url', '--push', remote], { cwd: dir });
    const pushUrl = pushed.ok ? String(pushed.stdout || '').trim().split(/\r?\n/)[0] : '';
    return { ok: true, fetchUrl: info.url, pushUrl: pushUrl || info.url };
  }

  async function makeFreshRepo({ sources = [], git = conflictGit, root = tmpdir() } = {}) {
    const dir = await mkdtemp(join(root, 'worca-fix-repo-'));
    const bad = async (error) => { await quietRemove(dir); return { ok: false, error }; };
    const init = await git(['init', '--bare', '--quiet', '--template=', '.'], { cwd: dir });
    if (!init.ok) return bad(firstError(init, 'git init failed'));
    for (const [key, value] of [['core.hooksPath', devNull], ['core.attributesFile', devNull], ['core.sparseCheckout', 'false'], ['core.useReplaceRefs', 'false'], ['core.fsmonitor', 'false']]) {
      const set = await git(['config', key, value], { cwd: dir });
      if (!set.ok) return bad(firstError(set, 'git config failed'));
    }
    for (const source of sources) {
      if (!source.shas.length || !source.from || String(source.from).startsWith('-')) return bad('a source for the new repository is not usable');
      const fetched = await git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', source.from, ...source.shas.map((sha) => `${sha}:refs/worca/${sha}`)],
        { cwd: dir, env: source.env || {}, timeout: RESOLVE_LIMITS.fetchMs, network: true });
      if (!fetched.ok) return bad(firstError(fetched, 'git fetch failed'));
    }
    for (const sha of sources.flatMap((x) => x.shas)) {
      const there = await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: dir });
      if (!there.ok) return bad(`the commit ${sha.slice(0, 7)} did not arrive`);
    }
    return { ok: true, dir };
  }

  async function remoteHead({ dir, url, env = {}, ref, git = conflictGit } = {}) {
    const r = await git(['ls-remote', url, ref], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
    if (!r.ok) return { ok: false, error: firstError(r, 'git ls-remote failed') };
    const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.endsWith(`\t${ref}`));
    return { ok: true, sha: line ? line.split('\t')[0] : null };
  }

  async function pushTo({ dir, url, env = {}, sha, branch, git = conflictGit } = {}) {
    if (!SHA_RE.test(String(sha || '')) || !isSafeBranchName(branch) || !url || String(url).startsWith('-')) return { ok: false, stderr: 'a commit, a branch and an address are required' };
    const r = await git(['push', '--no-follow-tags', url, `${sha}:refs/heads/${branch}`], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
    return { ok: r.ok, stderr: scrubGitText(r.stderr || '', 300) };
  }

  async function conflictPush({ dir, url, env = {}, branch, headSha, baseSha, commit, git = conflictGit, remoteHead: readHead = remoteHead, pushTo: push = pushTo }) {
    const part = 'push';
    const stop = (status, reason, detail = null, facts = {}) => result(part, status, reason, facts, { detail, prefer: 'fail' });
    if (!url || !isSafeBranchName(branch) || !SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || '')) || !SHA_RE.test(String(commit || ''))) {
      return stop('unknown', 'git-failed', 'the address, the branch and the commits must be valid');
    }
    const ref = `refs/heads/${branch}`;
    const there = await readHead({ dir, url, env, ref, git });
    if (!there?.ok) return stop('unknown', 'remote-unread', there?.error);
    if (there.sha !== headSha) return stop('refused', 'moved');
    const verified = await conflictVerify({ dir, headSha, baseSha, commit, prHead: there.sha, git });
    if (verified.status !== 'yes') return stop('refused', verified.status === 'unknown' ? 'not-verified' : verified.reason, verified.detail);
    const pushed = await push({ dir, url, env, sha: verified.commit, branch, git });
    if (!pushed?.ok) {
      const why = String(pushed?.stderr || '').trim().slice(0, 300);
      return /non-fast-forward|fetch first|stale info|\[rejected\]/i.test(why) ? stop('refused', 'moved') : stop('unknown', 'push-failed', why);
    }
    const now = await readHead({ dir, url, env, ref, git });
    return result(part, 'yes', null, { message: 'pushed', commit: verified.commit, branch, from: headSha, after: now?.ok ? now.sha : null });
  }

  async function conflictPushed({ dir, url, env = {}, branch, number, commit, git = conflictGit, remoteHead: readHead = remoteHead }) {
    const places = [['branch', `refs/heads/${branch}`], ['pull', `refs/pull/${Number(number)}/head`]];
    let unread = null;
    const tips = [];
    for (const [where, ref] of places) {
      const r = await readHead({ dir, url, env, ref, git });
      if (!r?.ok) { unread = r?.error || 'the remote could not be read'; continue; }
      if (r.sha) tips.push({ where, sha: r.sha });
    }
    for (const tip of tips) {
      if (tip.sha === commit) return { status: 'yes', sha: tip.sha, where: tip.where };
      const got = await git(['fetch', '--no-tags', '--no-write-fetch-head', url, `${tip.sha}:refs/worca/tip-${tip.where}`], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
      if (!got.ok) { unread = firstError(got, 'git fetch failed'); continue; }
      const inside = await git(['merge-base', '--is-ancestor', commit, tip.sha], { cwd: dir });
      if (inside.ok) return { status: 'yes', sha: tip.sha, where: tip.where };
      const known = await git(['cat-file', '-e', `${commit}^{commit}`], { cwd: dir });
      if (inside.code !== 1 && known.ok) unread = firstError(inside, 'git merge-base failed');
    }
    return unread ? { status: 'unknown', detail: unread } : { status: 'refused' };
  }

  async function conflictPushFrom({ dir, remote = 'origin', branch, headSha, baseSha, commit, git = conflictGit }) {
    const stop = (status, reason, detail) => result('push', status, reason, {}, { detail, prefer: 'fail' });
    if (!SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || '')) || !SHA_RE.test(String(commit || ''))) return stop('unknown', 'git-failed', 'the branch and the commits must be valid');
    const address = await remoteAddress({ dir, remote, git });
    if (!address.ok) return stop('unknown', 'remote-unread', address.error);
    const read = await credEnv('read', address.fetchUrl);
    if (read.error) return stop('unknown', 'fetch-failed', read.error);
    const fresh = await makeFreshRepo({ git, sources: [{ from: address.fetchUrl, env: read.env, shas: [headSha, baseSha] }, { from: dir, shas: [commit] }] });
    if (!fresh.ok) return stop('unknown', 'fetch-failed', fresh.error);
    try {
      const write = await credEnv('write', address.pushUrl);
      if (write.error) return stop('unknown', 'push-failed', write.error);
      return await conflictPush({ dir: fresh.dir, url: address.pushUrl, env: write.env, branch, headSha, baseSha, commit, git });
    } finally { await quietRemove(fresh.dir); }
  }

  return { credEnv, remoteAddress, makeFreshRepo, remoteHead, pushTo, conflictPush, conflictPushed, conflictPushFrom };
}
