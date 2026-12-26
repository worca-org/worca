import { writeFileSync } from 'node:fs';
import { scanSecrets, describeFindings } from '../../src/core/secret-scan.mjs';
import { parseRemoteUrl, sameRepo } from '../../src/core/forge.mjs';

export const REPO = 'worca-org/worca';
export const ISSUE = 919;

export function authStatus(run) {
  const r = run('gh', ['auth', 'status', '--hostname', 'github.com']);
  const account = `${r.stdout}\n${r.stderr}`.match(/Logged in to github\.com account (\S+)/)?.[1] ?? null;
  return r.code === 0 ? { ok: true, detail: `gh is signed in to github.com as ${account ?? 'an account'}` }
    : { ok: false, detail: 'gh auth status failed: run gh auth login' };
}

const LEGACY = { host: 'github.com', owner: 'SinishaDjukic', repo: 'worca-cc' };

export function originMatches(run, root) {
  const origin = parseRemoteUrl(run('git', ['-C', root, 'remote', 'get-url', 'origin']).stdout.trim());
  return [{ host: 'github.com', owner: 'worca-org', repo: 'worca' }, LEGACY].some((target) => sameRepo(origin, target));
}

export function postReport({ run, root, body, marker, file }) {
  if (!authStatus(run).ok) throw new Error('refusing to post: gh is not signed in (gh auth status failed)');
  if (!originMatches(run, root)) throw new Error(`refusing to post: origin is not github.com/${REPO}`);
  writeFileSync(file, body);
  const hits = scanSecrets(body);
  // Why: Every kind of finding must refuse, internal host names and addresses too: the comment is public once posted.
  if (hits.length) throw new Error(`refusing to post: ${describeFindings(hits)}`);
  const p = run('gh', ['issue', 'comment', String(ISSUE), '--repo', REPO, '--body-file', file]);
  if (p.code !== 0) throw new Error(`gh issue comment failed: ${p.stderr.trim()}`);
  const v = run('gh', ['issue', 'view', String(ISSUE), '--repo', REPO, '--comments']);
  if (v.code !== 0 || !v.stdout.includes(marker)) throw new Error(`posted (${p.stdout.trim()}), but gh issue view ${ISSUE} --comments does not show the report`);
  return { url: p.stdout.trim() };
}
