import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SECRET_PATHS, secretPathsFor, isSecretPath } from '../src/core/secret-paths.mjs';
import { overlayFiles } from '../src/core/exec-env/git-transfer.mjs';
import { git, scratchDirs } from './helpers/e2b-fixture.mjs';

const POSIX = { skip: process.platform === 'win32' };
const { tmp, cleanup } = scratchDirs(); after(cleanup);

test('defaults: .env*, *.pem, *.key, .npmrc, .netrc and id_* at any depth; ordinary names are not secrets', () => {
  assert.deepEqual([...DEFAULT_SECRET_PATHS], ['.env*', '*.pem', '*.key', '.npmrc', '.netrc', 'id_*']);
  assert.ok(Object.isFrozen(DEFAULT_SECRET_PATHS));
  for (const hit of ['a/b/.env.local', '.env', 'id_ed25519', 'deploy/key.pem', '.npmrc', 'x/.netrc', 'tls/server.key',
    '.ENV', 'Deploy/KEY.PEM', 'ID_RSA', './.env']) assert.ok(isSecretPath(hit), hit);
  for (const miss of ['src/env.ts', 'README.md', 'key.txt', 'pem', '.env/README.md']) assert.ok(!isSecretPath(miss), miss);
  assert.ok(!isSecretPath('x', []));
  assert.ok(isSecretPath('A/Secrets/t.txt', ['**/secrets/**']) && isSecretPath('a/secrets/t.txt', ['**/Secrets/**']), 'upper and lower case are one file on a Mac');
  assert.ok(isSecretPath('a/secrets/t.txt', ['**/secrets/**']), 'slash patterns match the whole path');
  assert.ok(!isSecretPath('.ssh/id_rsa', ['~/.ssh/**']), '~/ and // patterns never match a project path');
  assert.ok(isSecretPath('x.key', ['**/x.key']) && isSecretPath('a/b/x.key', ['**/x.key']), 'a leading **/ is any dirs, or none');
  assert.ok(isSecretPath('a/b/c', ['a/**']) && isSecretPath('a/b/c', ['a/*/c']) && !isSecretPath('a/b/d/c', ['a/*/c']), '* stays in one segment');
  assert.ok(!isSecretPath('ab/c', ['a*c']) && isSecretPath('a.b+c', ['a.b+c']) && !isSecretPath('aXb+c', ['a.b+c']), 'regex characters are literal');
});

function secretRepo() {
  const repo = tmp('worca-secret-repo-');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  writeFileSync(join(repo, '.env'), 'TOKEN=host-only\n');
  writeFileSync(join(repo, 'a.txt'), 'ordinary\n');
  return repo;
}

test('overlay: changed tracked secrets, project additions and secrets inside a mount stay home too', POSIX, async () => {
  const repo = secretRepo();
  writeFileSync(join(repo, 'prod.tfvars'), 'k=v\n');
  mkdirSync(join(repo, 'mnt'), { recursive: true });
  writeFileSync(join(repo, 'mnt', '.gitignore'), '*\n');
  writeFileSync(join(repo, 'mnt', 'note.md'), 'n\n');
  writeFileSync(join(repo, 'mnt', 'deploy.pem'), 'PEM\n');
  const out = await overlayFiles({ worktreeDir: repo, injected: ['mnt'], secretPaths: secretPathsFor({ secretPaths: ['*.tfvars'] }) });
  assert.deepEqual(out.files, ['a.txt']);
  assert.deepEqual(out.mounts, ['mnt/.gitignore', 'mnt/note.md']);
  assert.deepEqual(out.masked, ['.env', 'mnt/deploy.pem', 'prod.tfvars']);
});

