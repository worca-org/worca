import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';
import { forgeOf, forgeOfPrUrl, parseRemoteUrl, prIdentity, sameRepo } from '../src/core/forge.mjs';
import { guardedGitEnv } from '../src/core/git-guard.mjs';
import { createPr } from '../src/core/git-info.mjs';
import { gitEnvFor } from '../src/core/host-credentials.mjs';
import '../src/core/exec-env/index.mjs';

const SERVER = { WORCA_BB_SERVER_HOSTS: 'bbs.example.com' };

test('every spelling of a remote or a pull request address is one repository on one host', () => withEnv(SERVER, async () => {
  const remote = (url) => { const p = parseRemoteUrl(url); return p && [forgeOf(p), `${p.host}/${p.owner}/${p.repo}`]; };
  const pr = (url) => { const id = prIdentity(url); return id && [forgeOfPrUrl(url), id.key, id.number]; };
  const table = (read, want, ...urls) => urls.map((url) => ({ name: String(url), run: () => assert.deepEqual(read(url), want) }));
  await checkRows([
    ...table(remote, ['github', 'github.com/acme/api'], 'https://github.com/acme/api.git', 'https://me@github.com/acme/api', 'https://GitHub.com/acme/api/', 'git://github.com/acme/api.git/',
      'ssh://git@github.com/acme/api.git', 'ssh://git@ssh.github.com:443/acme/api.git', 'git@github.com:acme/api.git', 'git@github.com:/acme/api', 'github.com:acme/api'),
    ...table(remote, ['azure', 'dev.azure.com/acme/My Shop/api'], 'https://dev.azure.com/acme/My%20Shop/_git/api', 'https://acme@dev.azure.com/acme/My%20Shop/_git/api/', 'https://acme.visualstudio.com/My%20Shop/_git/api',
      'https://acme.visualstudio.com/DefaultCollection/My%20Shop/_git/api', 'git@ssh.dev.azure.com:v3/acme/My%20Shop/api', 'ssh://git@ssh.dev.azure.com/v3/acme/My%20Shop/api', 'acme@vs-ssh.visualstudio.com:v3/acme/My%20Shop/api'),
    ...table(remote, ['azure', 'dev.azure.com/acme/Shop/Shop'], 'https://dev.azure.com/acme/_git/Shop'),
    ...table(remote, ['bitbucket', 'bitbucket.org/acme/api'], 'https://bitbucket.org/acme/api.git', 'https://me@bitbucket.org/acme/api/', 'git@bitbucket.org:acme/api.git', 'ssh://git@bitbucket.org/acme/api.git', 'ssh://git@altssh.bitbucket.org:443/acme/api.git'),
    ...table(remote, ['bitbucket-server', 'bbs.example.com/PROJ/api'], 'https://bbs.example.com/scm/PROJ/api.git', 'https://me@bbs.example.com/scm/PROJ/api', 'ssh://git@bbs.example.com:7999/PROJ/api.git'),
    ...table(remote, [null, 'ghe.example.com/acme/api'], 'https://ghe.example.com/acme/api.git', 'ssh://git@ghe.example.com:2222/acme/api.git', 'git@ghe.example.com:acme/api.git'),
    ...table(remote, [null, 'github.com.evil.io/acme/api'], 'https://github.com.evil.io/acme/api.git', 'https://github.com@github.com.evil.io/acme/api.git'),
    ...table(remote, [null, 'bitbucket.org.evil.io/acme/api'], 'https://bitbucket.org.evil.io/acme/api.git'),
    ...table(remote, [null, 'acme.visualstudio.com.evil.io/_git/api'], 'https://acme.visualstudio.com.evil.io/Shop/_git/api'),
    ...table(remote, null, null, '', '/srv/git/api.git', '../api', 'C:\\repos\\api', 'C:/repos/api', 'file:///srv/git/api.git', 'https://github.com/only-owner'),
    ...table(pr, ['github', 'github.com/acme/api/pull/7', 7], 'https://github.com/acme/api/pull/7', 'http://www.GitHub.com/Acme/API/pull/7/files?w=1#diff-1', ' https://github.com/acme/api/pull/7/\n'),
    ...table(pr, ['azure', 'dev.azure.com/acme/my shop/api/pullrequest/7', 7], 'https://dev.azure.com/acme/My%20Shop/_git/api/pullrequest/7', 'https://acme.visualstudio.com/My%20Shop/_git/API/pullrequest/7?_a=files'),
    ...table(pr, ['bitbucket', 'bitbucket.org/acme/api/pull-requests/7', 7], 'https://bitbucket.org/acme/api/pull-requests/7', 'https://bitbucket.org/Acme/API/pull-requests/7/diff#chg-a.js'),
    ...table(pr, ['bitbucket-server', 'bbs.example.com/proj/api/pull-requests/7', 7], 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/7', 'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/7/overview?x=1'),
    ...table(pr, null, null, '', 'https://github.com/acme/api/pull/0', 'https://github.com/acme/api/issues/7', 'https://ghe.example.com/acme/api/pull/7', 'https://github.com.evil.io/acme/api/pull/7', 'https://github.com@evil.io/acme/api/pull/7',
      'https://dev.azure.com/acme/Shop/_git/api/pullrequest/0', 'https://dev.azure.com.evil.io/acme/Shop/_git/api/pullrequest/7', 'https://bitbucket.org/acme/api/pull-requests/0', 'https://bitbucket.org.evil.io/acme/api/pull-requests/7',
      'https://bbs.example.com/projects/PROJ/repos/api/pull-requests/0', 'https://gitlab.com/acme/api/-/merge_requests/7'),
    { name: 'capital letters do not make another repository, another owner does', run: () => {
      const is = (a, b) => sameRepo(parseRemoteUrl(a), parseRemoteUrl(b));
      assert.equal(is('https://github.com/Acme/API.git', 'git@github.com:acme/api'), true);
      assert.equal(is('https://github.com/acme/api.git', 'https://github.com/fork/api.git'), false);
    } },
  ]);
}));

const TOKENS = { WORCA_GH_READ_TOKEN: 'tok-gh-read', WORCA_GH_WRITE_TOKEN: 'tok-gh-write', GH_TOKEN: 'tok-gh-own', GITHUB_TOKEN: 'tok-gh-ci',
  WORCA_ADO_READ_TOKEN: 'tok-ado-read', WORCA_ADO_WRITE_TOKEN: 'tok-ado-write', AZURE_DEVOPS_EXT_PAT: 'tok-ado-cli', WORCA_ADO_BOARDS_TOKEN: 'tok-ado-boards',
  WORCA_BB_READ_TOKEN: 'tok-bb-read', WORCA_BB_WRITE_TOKEN: 'tok-bb-write', WORCA_BB_SERVER_READ_TOKEN: 'tok-bbs-read', WORCA_BB_SERVER_WRITE_TOKEN: 'tok-bbs-write',
  WORCA_JIRA_TOKEN: 'tok-jira', E2B_API_KEY: 'tok-e2b' };
const tokensIn = (text) => [...new Set(text.match(/tok-[a-z0-9-]+/g))].sort();

test('git asks for a login: each code host gets its own token and no other host does', { skip: process.platform === 'win32' && 'the helpers are shell functions' }, () => {
  const dir = tmpDir('code-hosts-');
  writeFileSync(join(dir, 'gitconfig'), '[credential]\n\thelper = "!f() { echo username=me; echo password=persons-own; }; f"\n[http "https://bbs.example.com/"]\n\textraHeader = Authorization: Bearer persons-own\n');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nenv > '${dir}/gh-env'\necho https://github.com/acme/api/pull/1\n`, { mode: 0o755 });
  const HOSTS = ['github.com', 'dev.azure.com', 'acme.visualstudio.com', 'bitbucket.org', 'bitbucket.org.evil.io', 'ghe.example.com'];
  const git = (env, args, input) => spawnSync('git', args, { cwd: dir, env, input, encoding: 'utf8' }).stdout;
  const login = (env, host) => /^password=(.*)$/m.exec(git(env, ['credential', 'fill'], `protocol=https\nhost=${host}\n\n`))?.[1];
  const person = { GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', PATH: `${dir}${delimiter}${process.env.PATH}` };
  const noOther = Object.fromEntries(['WORCA_ADO_TOKEN', 'WORCA_BB_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_SERVER_TOKEN', 'WORCA_GH_APP_ID', 'WORCA_BROKER_URL', 'GIT_CONFIG_COUNT'].map((k) => [k, undefined]));
  return withEnv({ ...SERVER, ...noOther, ...person, ...TOKENS }, () => checkRows([
    ...['read', 'write'].flatMap((role) => [
      ...[['https://github.com/acme/api.git', `tok-gh-${role}`, ['github.com']],
        ['https://dev.azure.com/acme/Shop/_git/api', `tok-ado-${role}`, ['dev.azure.com', 'acme.visualstudio.com']],
        ['https://acme.visualstudio.com/Shop/_git/api', `tok-ado-${role}`, ['dev.azure.com', 'acme.visualstudio.com']],
        ['https://bitbucket.org/acme/api.git', `tok-bb-${role}`, ['bitbucket.org']],
      ].map(([url, token, own]) => ({ name: `${role} ${url}`, run: async () => {
        const { env } = await gitEnvFor(role, url);
        assert.deepEqual(tokensIn(JSON.stringify(env)), [token]);
        const guarded = await guardedGitEnv(dir, { env });
        assert.deepEqual(HOSTS.map((h) => [h, login(guarded, h)]), HOSTS.map((h) => [h, own.includes(h) ? token : 'persons-own']));
      } })),
      { name: `${role} on a Bitbucket Server`, run: async () => {
        const { env } = await gitEnvFor(role, 'https://bbs.example.com/scm/PROJ/api.git');
        assert.deepEqual(tokensIn(JSON.stringify(env)), [`tok-bbs-${role}`]);
        const headers = git(env, ['config', '--get-all', 'http.https://bbs.example.com/.extraHeader']).split('\n').slice(0, -1);
        assert.deepEqual(headers.slice(headers.lastIndexOf('') + 1), [`Authorization: Bearer tok-bbs-${role}`]);
        assert.equal(git(env, ['config', '--get-urlmatch', 'http.extraHeader', 'https://bbs.example.com.evil.io/scm/PROJ/api.git']), '');
      } },
      ...['https://bitbucket.org.evil.io/acme/api.git', 'https://ghe.example.com/acme/api.git', 'https://git.example.com/scm/PROJ/api.git'].map((url) => ({ name: `${role} ${url}`, run: async () => {
        assert.deepEqual(tokensIn(JSON.stringify((await gitEnvFor(role, url)).env)), []);
      } })),
    ]),
    { name: 'gh, which starts git itself', run: async () => {
      assert.equal((await createPr({ projectDir: dir, base: 'main', head: 'x', title: 'T' })).ok, true);
      assert.deepEqual(tokensIn(readFileSync(join(dir, 'gh-env'), 'utf8')), ['tok-gh-write']);
    } },
  ]));
});
