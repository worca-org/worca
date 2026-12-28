import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { copyFixture, writeSkill, skillMd } from './helpers/skills-registry-fixtures.mjs';
import { stageImport } from '../src/core/skills-registry/import.mjs';
import { stagesDir, SkillLibraryError } from '../src/core/skills-registry/library.mjs';

const root = useTempHome(after);
beforeEach(() => { process.env.WORCA_HOME = mkdtempSync(join(root, 'h-')); });

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
  { cwd, encoding: 'utf8' }).trim();
const stages = () => (existsSync(stagesDir()) ? readdirSync(stagesDir()) : []);
const rejects = (p, status) => assert.rejects(p, (e) => e instanceof SkillLibraryError && e.status === status);

function repo(name, files) {
  const work = mkdtempSync(join(root, `${name}-`));
  git(work, 'init', '-q', '-b', 'main');
  const bare = join(root, `${name}-${Date.now()}.git`);
  const push = (more, msg) => {
    writeSkill(work, more);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', msg);
    git(work, 'push', '-q', bare, 'main');
    return git(work, 'rev-parse', 'HEAD');
  };
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  const first = push(files, 'one');
  return { url: pathToFileURL(bare).href, bare, work, push, first };
}

let multi;
let single;
before(() => {
  multi = repo('multi', {
    'README.md': '# skills\n',
    'skills/release-notes/SKILL.md': skillMd('release-notes', 'Drafts release notes.'),
    'skills/release-notes/scripts/collect.sh': '#!/bin/sh\ngit log --oneline -5\n',
    'skills/other/SKILL.md': skillMd('other'),
  });
  single = repo('single', { 'tools/x.txt': 'x\n' });
  copyFixture('alpha', single.work, 'only');
  single.first = single.push({}, 'alpha');
});

test('refused before git runs: credentials in the URL, option-shaped URLs and refs, paths out of the repo', async () => {
  let ran = false;
  const fetchGit = async () => { ran = true; return { sha: 'x', subdir: null, candidates: [] }; };
  const tok = 'gh' + 'p_' + 'A1b2C3d4E5'.repeat(3);
  const cases = [
    { url: 'https://user:ghp_secret@github.com/acme/skills.git' },
    { url: `https://${tok}@github.com/acme/skills.git` },
    { url: 'https://alice@bitbucket.org/acme/skills.git' },
    { url: 'https://example.com/acme/skills.git?private_token=abc' },
    { url: 'ssh://alice:hunter2@example.com/acme/skills.git' },
    { url: `${tok}@example.com:acme/skills.git` },
    { url: `ssh://${tok}@example.com/acme/skills.git` },
    { url: 'https://github.com/acme/skills.git#access_token=abc' },
    { url: 'file://alice:hunter2@localhost/srv/skills.git' },
    { url: '-uhttps://x' },
    { url: '--upload-pack=touch /tmp/x' },
    { url: 'ext::sh -c touch% /tmp/x' },
    { url: '/local/path' },
    { url: 'https://x/a b' },
    { url: 'https://CORP\\jdoe:Secret1@tfs.example.com/acme/skills' },
    { url: `https://${tok}\\@github.com/acme/skills.git` },
    { url: 'ssh://example.com?alice:hunter2@other.example.com/acme/skills.git' },
    { url: 'ssh://alice%3Ahunter2@example.com/acme/skills.git' },
    { url: 'ssh://alice%3Ahunter2%40example.com/acme/skills.git' },
    { url: `ssh://${tok}%40github.com/acme/skills.git` },
    { url: 'ssh://evil.example%2F@github.com/acme/skills.git' },
    { url: 'git://evil.example%2F@github.com/acme/skills.git' },
    { url: 'ssh://u%0Aname@example.com/acme/skills.git' },
    { url: 'ssh://[evil.example]@github.com/acme/skills.git' },
    { url: 'ssh://git@[127.0.0.1]@github.com/acme/skills.git' },
    { url: 'git://[127.0.0.1]@github.com/acme/skills.git' },
    { url: `ssh://u${String.fromCharCode(27)}[31m@example.com/acme/skills.git` },
    { url: `git@example.com:acme/${String.fromCharCode(1)}skills.git` },
    { url: `ssh://u${String.fromCharCode(0x9b)}31m@example.com/acme/skills.git` },
    { url: `git@example.com:${tok}@[127.0.0.1]:acme/skills.git` },
    { url: 'file://github.com/srv/skills.git' },
    { url: 'https:///github.com/acme/skills.git' },
    { url: 'git:///acme/skills.git' },
    { url: `https://${String.fromCodePoint(0xff47)}ithub.com/acme/skills.git` },
    { url: `ssh://j${String.fromCodePoint(0xf6)}rg@example.com/acme/skills.git` },
    { url: 'git://alice@example.com/acme/skills.git' },
    { url: multi.url, ref: '--output=/tmp/x' },
    { url: multi.url, ref: 'a..b' },
    { url: multi.url, subdir: '../x' },
    { url: multi.url, subdir: '-x/y' },
    { url: multi.url, subdir: 'a//b' },
  ];
  for (const src of cases) await rejects(stageImport({ kind: 'git', ...src }, { fetchGit }), 400);
  assert.equal(ran, false);
  assert.deepEqual(stages(), []);
  for (const url of ['git@github.com:acme/skills.git', 'ssh://git@example.com:2222/acme/skills.git', 'ssh://git@example.com/acme/my%20skills.git', 'ssh://git@[::1]/acme/skills.git',
    'https://github.com/acme/sk-agent-skills-collection.git', 'git@github.com:acme/sk-skills-for-claude-code.git', 'file://localhost/srv/skills.git']) {
    assert.equal((await stageImport({ kind: 'git', url, subdir: 'x' }, {
      fetchGit: async ({ dest }) => { writeSkill(dest, { 'SKILL.md': skillMd('x') }); return { sha: 'f'.repeat(40), subdir: 'x', candidates: ['x'] }; },
    })).name, 'x', `${url}: an ssh user name without a password, an IPv6 host, or a repository named sk-…, is accepted`);
  }
});
