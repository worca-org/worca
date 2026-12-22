// test/github-remote.test.mjs — one set of pull request URLs through everything that reads one: the GitHub parser
// (src/shared/github-remote.mjs), forge.mjs, the metrics timeline and git-info's calls to gh. A URL that is a pull
// request to one of them is one to all. The two exceptions stand in their own column: the strict form (a URL Worca
// itself would write) and a chat's scope link, which takes https only.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseGithubPrUrl, forgeOfPrUrl, prNumberFromUrl, prIdentity, linkTargetOf } from '../src/core/forge.mjs';
import { parsePrUrl } from '../src/core/metrics/prs.mjs';
import {
  createDraftRelease, prChecks, prWatchSnapshot, prWatchJobLog, prWatchReply, prWatchComment, lookupPrForBranch, _testing as gitInfo,
} from '../src/core/git-info.mjs';
import { limitBlocked, _testing as hostLimits } from '../src/core/host-rate-limit.mjs';
import { checkRows } from './helpers/rows.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ENV = {
  WORCA_GH_READ_TOKEN: 'read-token', WORCA_GH_WRITE_TOKEN: 'write-token', GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_HOST: undefined,
  WORCA_GH_AS_PERSON: undefined, WORCA_BROKER_URL: undefined, WORCA_GH_APP_ID: undefined, WORCA_GH_APP_KEY_FILE: undefined, WORCA_GH_APP_KEY_B64: undefined,
  WORCA_ADO_TOKEN: undefined, WORCA_ADO_READ_TOKEN: undefined, WORCA_ADO_WRITE_TOKEN: undefined, AZURE_DEVOPS_EXT_PAT: undefined,
  WORCA_BB_TOKEN: undefined, WORCA_BB_READ_TOKEN: undefined, WORCA_BB_WRITE_TOKEN: undefined,
  WORCA_BB_SERVER_HOSTS: 'bbs.example.com', WORCA_BB_SERVER_TOKEN: undefined, WORCA_BB_SERVER_READ_TOKEN: undefined, WORCA_BB_SERVER_WRITE_TOKEN: undefined,
};

afterEach(() => gitInfo.reset());

const PR = 'https://github.com/acme/app/pull/7';
const GH = { owner: 'acme', repo: 'app', number: 7 };

// url → `gh`: the github.com pull request it names, null for none; `strict`: also the strict form; `link` (as `gh`
// unless it says otherwise): a chat may take its scope from it; `number`: what prNumberFromUrl reads where `gh` is null
// (a GitHub Enterprise server is not on any list, but its URL has the same shape); `other`: the forge and the timeline's
// key of a pull request on another host.
const URLS = [
  { url: PR, gh: GH, strict: true },
  { url: 'http://github.com/acme/app/pull/7', gh: GH, link: false },
  { url: 'https://www.github.com/acme/app/pull/7', gh: GH },
  { url: 'HTTPS://GitHub.com/Acme/App/pull/7', gh: { owner: 'Acme', repo: 'App', number: 7 } },
  { url: `${PR}/`, gh: GH },
  { url: `${PR}/files`, gh: GH },
  { url: `${PR}/files?w=1#diff-1`, gh: GH },
  { url: `${PR}?x=1`, gh: GH },
  { url: `${PR}#issuecomment-1`, gh: GH },
  { url: ` ${PR}\n`, gh: GH },
  { url: 'https://u:p@github.com/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://github.com:443/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://github.com.evil.com/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://www.github.com.evil.com/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://github.com@evil.com/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://evil.com/github.com/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://githubxcom/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://ghe.corp/acme/app/pull/7', gh: null, number: 7 },
  { url: 'https://github.com/a@b/app/pull/7', gh: null, number: 7 },
  { url: 'https://github.com/a b/app/pull/7', gh: null, number: 7 },
  { url: `${PR}abc`, gh: null, number: 7 },
  { url: 'https://github.com/acme/app/pull/0', gh: null, number: null },
  { url: 'https://github.com/acme/app/pull/99999999999999999999', gh: null, number: 1e20 },
  { url: 'https://github.com/acme/app/pulls/7', gh: null, number: null },
  { url: 'https://github.com/acme/app/issues/7', gh: null, number: null, link: true },
  { url: 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/7', gh: null, number: 7, other: { forge: 'bitbucket-server', metrics: null } },
  { url: 'https://bbs-else.com/projects/PROJ/repos/api/pull-requests/7', gh: null, number: 7 },   // a server that is not on the host list
  { url: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/9', gh: null, number: 9, link: true,
    other: { forge: 'azure', metrics: { repo: 'dev.azure.com/acme/shop/api', number: 9 } } },
  { url: 'https://bitbucket.org/acme/api/pull-requests/12/diff', gh: null, number: 12, link: true,
    other: { forge: 'bitbucket', metrics: { repo: 'bitbucket.org/acme/api', number: 12 } } },
  { url: null, gh: null, number: null },
  { url: 42, gh: null, number: null },
];
const table = (run) => checkRows(URLS.map((row) => ({ name: JSON.stringify(row.url), run: () => run(row) })));
const parsed = (gh) => gh && { ...gh, url: `https://github.com/${gh.owner}/${gh.repo}/pull/${gh.number}` };

test('parseGithubPrUrl: strict unless a caller asks for lenient; both answer the canonical URL', () => table(({ url, gh, strict }) => {
  assert.deepEqual(parseGithubPrUrl(url), strict ? parsed(gh) : null, 'strict');
  assert.deepEqual(parseGithubPrUrl(url, { lenient: true }), parsed(gh), 'lenient');
}));

test('one URL is the same pull request to forge.mjs and to the metrics timeline', () => withEnv(ENV, () => table(({ url, gh, link = !!gh, number, other }) => {
  assert.equal(forgeOfPrUrl(url), gh ? 'github' : other?.forge ?? null, 'forgeOfPrUrl');
  assert.equal(prNumberFromUrl(url), gh ? gh.number : number, 'prNumberFromUrl');
  const id = prIdentity(url);
  if (gh) {
    assert.deepEqual(id, { forge: 'github', ...gh, key: `github.com/${gh.owner}/${gh.repo}/pull/${gh.number}`.toLowerCase() }, 'prIdentity');
    assert.deepEqual(linkTargetOf(url), link ? { kind: 'repo', host: 'github.com', owner: gh.owner, repo: gh.repo } : null, 'linkTargetOf');
  } else {
    assert.notEqual(id?.forge, 'github', 'prIdentity');
    assert.equal(!!linkTargetOf(url), link, 'linkTargetOf');
  }
  assert.deepEqual(parsePrUrl(url), gh ? { repo: `${gh.owner}/${gh.repo}`, number: gh.number } : other?.metrics ?? null, 'the timeline');
})));

/** `call()` with gh answering a failure: the arguments of every gh call it made. */
async function ghCalls(call) {
  const calls = [];
  gitInfo.setRunner(async (cmd, args) => { if (cmd === 'gh') calls.push(args); return { ok: false, stdout: '', stderr: 'no', code: 1 }; });
  await call();
  return calls;
}
const valueOf = (args, name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const after = (args, flag) => args[args.indexOf(flag) + 1];

test('one URL is the same pull request to every gh call that names its repository', () => withEnv(ENV, () => table(async ({ url, gh, other }) => {
  if (other) return;   // it goes to that host's own adapter
  const slug = gh && `${gh.owner}/${gh.repo}`;
  const release = await ghCalls(() => createDraftRelease({ prUrl: url, tag: 'v1' }));
  assert.deepEqual(release.map((a) => after(a, '--repo')), gh ? [slug] : [], 'createDraftRelease');

  const snapshot = await ghCalls(() => prWatchSnapshot({ prUrl: url }));
  assert.deepEqual(snapshot.map((a) => [valueOf(a, 'owner'), valueOf(a, 'repo'), valueOf(a, 'number')]), gh ? [[gh.owner, gh.repo, String(gh.number)]] : [], 'the watch snapshot');
  const log = await ghCalls(() => prWatchJobLog({ prUrl: url, databaseId: 5 }));
  assert.deepEqual(log.map((a) => after(a, '--repo')), gh ? [slug] : [], 'the job log');
  const reply = await ghCalls(() => prWatchReply({ prUrl: url, threadId: 'T1', body: 'done' }));
  assert.deepEqual(reply.map((a) => valueOf(a, 'threadId')), gh ? ['T1'] : [], 'a reply');
  const comment = await ghCalls(() => prWatchComment({ prUrl: url, body: 'done' }));
  assert.deepEqual(comment.map((a) => [a[2], after(a, '--repo')]), gh ? [[String(gh.number), slug]] : [], 'a comment');
  const checks = await ghCalls(() => prChecks({ prUrl: url }));
  assert.deepEqual(checks.filter((a) => a[0] === 'api').map((a) => [valueOf(a, 'owner'), valueOf(a, 'repo')]), gh ? [[gh.owner, gh.repo]] : [], 'the base branch checks');
  assert.equal(checks.length, gh ? 2 : 0, 'the checks');
})));

test('a www.github.com pull request counts against github.com\'s limit, not one of its own', () => withEnv(ENV, async () => {
  const probes = [];
  gitInfo.setRunner(async (cmd, args) => {
    if (args[1] === 'rate_limit') { probes.push(after(args, '--hostname')); return { ok: false, stdout: '', stderr: '', code: 1 }; }
    return cmd === 'gh' && args[1] === 'view' ? { ok: false, stdout: '', stderr: 'GraphQL: API rate limit exceeded', code: 1 } : { ok: false, stdout: '', stderr: '', code: 1 };
  });
  hostLimits.useDir(tmpDir('github-limit-'));
  const r = await lookupPrForBranch({ projectDir: '/r', head: 'feat', prUrl: 'https://www.github.com/acme/app/pull/7' });
  assert.equal(r.reason, 'rate-limited');
  assert.deepEqual(probes, ['github.com']);
  assert.equal(limitBlocked({ host: 'github.com', resource: 'graphql' })?.until, r.retryAt);
  assert.equal(limitBlocked({ host: 'www.github.com', resource: 'graphql' }), null);
}));
